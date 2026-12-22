/**
 * v5.0《IRON CLASH // 赛博楼顶机甲对拳》—— 模块化程序化格斗机甲工厂 × 15 关节动作原语动画器
 *
 * 彻底消灭 `isRonin` / `'valkyrie' | 'ronin'` 硬编码分支，完全由 `MechaDef.assembly` + `MechaDef.animProfile` 驱动：
 * - 5 大部件插槽 × 20 种零外部资源程序化几何样式（`headStyle / shoulderStyle / chestStyle / spineStyle / forearmStyle`）
 * - `Bake-at-Build` 体型缩放（`rot -> pos -> bakeScale -> applyBoxTriplanarUV`），`{1,1,1}` 零浮点漂移 100% 复刻 `valkyrie`/`ronin`
 * - `PosePrimitive` 24 动作原语 + 行为元数据表（`spinYaw / snappy / leaping / burstJet`）+ 解剖学限位修饰器
 * - 攻守独立 `upperLen + lowerLen - 0.04` 臂展约束与精确 BVH 弹反接触、整身/靴底实零接地
 */

import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type {
  ActionState,
  IMechaRig,
  MechaId,
  MechaRenderState,
  MechaSocketName,
  PoseModifier,
  PosePrimitiveId,
} from '../types/game';
import type {
  BodyScale,
  ChestStyle,
  ForearmStyle,
  HeadStyle,
  MechaDef,
  ShoulderStyle,
  SpineStyle,
  TrimMaterialRouting,
} from '../types/registry';
import { getMechaDef } from '../config/mechas';
import type { ProceduralTexturePack } from './materials/proceduralTextures';
import {
  createMechaMaterialSet,
  type MechaMaterialSet,
} from './materials/mechaPalette';
import { createEnergyShieldMaterial } from './shaders/energyShieldShader';
import {
  createThrusterFlameGeometry,
  createThrusterFlameMaterial,
} from './shaders/thrusterFlameShader';

export type ParryHandSocket = 'leftHand' | 'rightHand';

/** v5.6 分机体大招蓄力英雄姿势 ID（向后兼容旧版 'ult_charge' 回退，不改动 registry.ts 联合类型） */
export type UltChargePoseId =
  | 'valk_ult_charge'
  | 'ronin_ult_charge'
  | 'titan_ult_charge'
  | 'phantom_ult_charge';

type InternalPoseId = PosePrimitiveId | UltChargePoseId;

/** 根据机甲 ID 解析专属大招蓄力英雄姿势（未知机体安全回退至 'ult_charge'） */
export function resolveUltChargePoseId(mechaId: string): UltChargePoseId | 'ult_charge' {
  switch (mechaId) {
    case 'valkyrie':
      return 'valk_ult_charge';
    case 'ronin':
      return 'ronin_ult_charge';
    case 'titan':
      return 'titan_ult_charge';
    case 'phantom':
      return 'phantom_ult_charge';
    default:
      return 'ult_charge';
  }
}

export interface ParryContactParams {
  readonly guardHand: ParryHandSocket;
  readonly incomingHand: ParryHandSocket;
  readonly cameraPos: { readonly x: number; readonly y: number; readonly z: number };
  readonly blend: number;
  readonly surfaceClearance?: number;
  /** Optional explicit override for all-4-pair collision-only separation (defaults to true). */
  readonly preventAllPairPenetration?: boolean;
}

type MaterialSlot =
  | 'primary'
  | 'frame'
  | 'accent'
  | 'silver'
  | 'visorGlass'
  | 'coreEmissive'
  | 'secondaryEmissive'
  | 'fistGlowMat';

// ============================================================================
// 1. 流线仿生曲面几何原语（平滑回转体 / 多段椭圆放样 / 双曲厚壁装甲片 / 曲线双角）
// ============================================================================

interface LoftRing {
  readonly y: number;
  readonly rx: number;
  readonly rz: number;
  readonly ox?: number;
  readonly oz?: number;
  /** 前半侧 (+Z) 深度缩放，用于雕出胸肌隆起、胫骨前缘、后脑弧线 */
  readonly frontScale?: number;
  /** 后半侧 (-Z) 深度缩放，用于雕出背阔肌、小腿腓肠肌隆起 */
  readonly backScale?: number;
}

/** 盒式三向米制 UV 映射（严格保留光滑顶点法线，绝不破坏曲面高光） */
function applyBoxTriplanarUV(geo: THREE.BufferGeometry, tileMeters = 1.15): void {
  const pos = geo.attributes.position as THREE.BufferAttribute;
  let norm = geo.attributes.normal as THREE.BufferAttribute | undefined;
  if (!norm) {
    geo.computeVertexNormals();
    norm = geo.attributes.normal as THREE.BufferAttribute;
  }
  const invTile = 1.0 / tileMeters;
  const uvs = new Float32Array(pos.count * 2);
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const ax = Math.abs(norm.getX(i));
    const ay = Math.abs(norm.getY(i));
    const az = Math.abs(norm.getZ(i));
    if (ax >= ay && ax >= az) {
      uvs[i * 2] = z * invTile;
      uvs[i * 2 + 1] = y * invTile;
    } else if (ay >= ax && ay >= az) {
      uvs[i * 2] = x * invTile;
      uvs[i * 2 + 1] = z * invTile;
    } else {
      uvs[i * 2] = x * invTile;
      uvs[i * 2 + 1] = y * invTile;
    }
  }
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
}

/** 转为非索引几何体（完整继承平滑顶点法线），清理多余属性保证 mergeGeometries 100% 安全 */
function normalizeGeometry(raw: THREE.BufferGeometry): THREE.BufferGeometry {
  if (!raw.attributes.normal) {
    raw.computeVertexNormals();
  }
  const g = raw.index ? raw.toNonIndexed() : raw.clone();
  if (!g.attributes.uv) {
    g.setAttribute(
      'uv',
      new THREE.BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2),
    );
  }
  for (const key of Object.keys(g.attributes)) {
    if (key !== 'position' && key !== 'normal' && key !== 'uv') {
      g.deleteAttribute(key);
    }
  }
  raw.dispose();
  return g;
}

/**
 * 原语 1：多段流线椭圆放样仿生体 (createBionicLoft)
 * 专为倒三角躯干、仿生肌束腰腹、健美大腿、流线小腿、雕塑头颅与饱满上臂而生！
 * 使用严格逆时针外法线索引网格并提前计算平滑法线，彻底消灭方块棱角。
 */
function createBionicLoft(
  rings: readonly LoftRing[],
  radialSegs = 16,
  capBottom = true,
  capTop = true,
): THREE.BufferGeometry {
  const numRings = rings.length;
  const ringStride = radialSegs + 1;
  const positions: number[] = [];
  const indices: number[] = [];

  for (let r = 0; r < numRings; r++) {
    const ring = rings[r];
    const ox = ring.ox ?? 0;
    const oz = ring.oz ?? 0;
    const fScale = ring.frontScale ?? 1.0;
    const bScale = ring.backScale ?? 1.0;
    for (let j = 0; j <= radialSegs; j++) {
      const theta = (j / radialSegs) * Math.PI * 2;
      const cs = Math.cos(theta);
      const sn = Math.sin(theta);
      const zMul = sn >= 0 ? fScale : bScale;
      positions.push(ox + ring.rx * cs, ring.y, oz + ring.rz * sn * zMul);
    }
  }

  // 侧壁（严格外法线：T_y × T_theta = (cos, 0, sin)）
  for (let r = 0; r < numRings - 1; r++) {
    const rowA = r * ringStride;
    const rowB = (r + 1) * ringStride;
    for (let j = 0; j < radialSegs; j++) {
      const a = rowA + j;
      const b = rowB + j;
      const c = rowB + j + 1;
      const d = rowA + j + 1;
      indices.push(a, b, c, a, c, d);
    }
  }

  // 顶盖 (+Y 外法线)
  if (capTop) {
    const topRing = rings[numRings - 1];
    const topCenterIdx = positions.length / 3;
    positions.push(topRing.ox ?? 0, topRing.y, topRing.oz ?? 0);
    const topRow = (numRings - 1) * ringStride;
    for (let j = 0; j < radialSegs; j++) {
      indices.push(topCenterIdx, topRow + j + 1, topRow + j);
    }
  }

  // 底盖 (-Y 外法线)
  if (capBottom) {
    const botRing = rings[0];
    const botCenterIdx = positions.length / 3;
    positions.push(botRing.ox ?? 0, botRing.y, botRing.oz ?? 0);
    for (let j = 0; j < radialSegs; j++) {
      indices.push(botCenterIdx, j, j + 1);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/**
 * 原语 2：双曲厚壁分段仿生装甲壳片 (createThickArcShell)
 * 在 [phiStart, phiEnd] 弧段内沿多段椭圆轮廓生成有真实厚度与闭合边缘的双曲装甲片，
 * 用于雕出贴合肌纤维的胸肌甲片、弧面肩甲、流线大腿外甲、小腿护胫甲与小臂护腕！
 */
function createThickArcShell(
  rings: readonly LoftRing[],
  phiStart: number,
  phiEnd: number,
  thickness: number,
  arcSegs = 12,
): THREE.BufferGeometry {
  const numRings = rings.length;
  const cols = arcSegs + 1;
  const positions: number[] = [];
  const indices: number[] = [];

  const evalRingPoint = (ring: LoftRing, phi: number, radDelta: number): [number, number, number] => {
    const cs = Math.cos(phi);
    const sn = Math.sin(phi);
    const zMul = sn >= 0 ? (ring.frontScale ?? 1.0) : (ring.backScale ?? 1.0);
    const rx = Math.max(0.004, ring.rx + radDelta);
    const rz = Math.max(0.004, ring.rz * zMul + radDelta);
    return [(ring.ox ?? 0) + rx * cs, ring.y, (ring.oz ?? 0) + rz * sn];
  };

  // 外曲面顶点 [0 .. numRings * cols - 1]
  for (let r = 0; r < numRings; r++) {
    for (let j = 0; j <= arcSegs; j++) {
      const phi = phiStart + (j / arcSegs) * (phiEnd - phiStart);
      const p = evalRingPoint(rings[r], phi, thickness * 0.5);
      positions.push(p[0], p[1], p[2]);
    }
  }

  // 内曲面顶点 [innerBase .. innerBase + numRings * cols - 1]
  const innerBase = numRings * cols;
  for (let r = 0; r < numRings; r++) {
    for (let j = 0; j <= arcSegs; j++) {
      const phi = phiStart + (j / arcSegs) * (phiEnd - phiStart);
      const p = evalRingPoint(rings[r], phi, -thickness * 0.5);
      positions.push(p[0], p[1], p[2]);
    }
  }

  const cw = phiEnd >= phiStart;

  // 外壁 + 内壁
  for (let r = 0; r < numRings - 1; r++) {
    const oA = r * cols;
    const oB = (r + 1) * cols;
    const iA = innerBase + oA;
    const iB = innerBase + oB;
    for (let j = 0; j < arcSegs; j++) {
      if (cw) {
        indices.push(oA + j, oB + j, oB + j + 1, oA + j, oB + j + 1, oA + j + 1);
        indices.push(iA + j, iB + j + 1, iB + j, iA + j, iA + j + 1, iB + j + 1);
      } else {
        indices.push(oA + j, oB + j + 1, oB + j, oA + j, oA + j + 1, oB + j + 1);
        indices.push(iA + j, iB + j, iB + j + 1, iA + j, iB + j + 1, iA + j + 1);
      }
    }
  }

  // 上下封边
  const topO = (numRings - 1) * cols;
  const topI = innerBase + topO;
  for (let j = 0; j < arcSegs; j++) {
    if (cw) {
      // 顶封边 (+Y)
      indices.push(topO + j, topI + j, topI + j + 1, topO + j, topI + j + 1, topO + j + 1);
      // 底封边 (-Y)
      indices.push(j, j + 1, innerBase + j + 1, j, innerBase + j + 1, innerBase + j);
    } else {
      indices.push(topO + j, topI + j + 1, topI + j, topO + j, topO + j + 1, topI + j + 1);
      indices.push(j, innerBase + j + 1, j + 1, j, innerBase + j, innerBase + j + 1);
    }
  }

  // 左右侧封边
  for (let r = 0; r < numRings - 1; r++) {
    const o0 = r * cols;
    const o1 = (r + 1) * cols;
    const i0 = innerBase + o0;
    const i1 = innerBase + o1;
    const oe0 = o0 + arcSegs;
    const oe1 = o1 + arcSegs;
    const ie0 = innerBase + oe0;
    const ie1 = innerBase + oe1;
    if (cw) {
      indices.push(o0, i0, i1, o0, i1, o1);
      indices.push(oe0, oe1, ie1, oe0, ie1, ie0);
    } else {
      indices.push(o0, i1, i0, o0, o1, i1);
      indices.push(oe0, ie1, oe1, oe0, ie0, ie1);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/** 原语 3：平滑回转曲面 (LatheGeometry)，用于关节球套、颈环、流线护臂与脚踝结构 */
function createLathePart(
  profile: readonly [number, number][],
  segments = 16,
): THREE.BufferGeometry {
  // LatheGeometry 要求轮廓点沿 Y 递增以保证外法线朝外；若首尾 Y 递减则自动反转防呆
  const ordered =
    profile.length >= 2 && profile[0][1] > profile[profile.length - 1][1]
      ? [...profile].reverse()
      : profile;
  const pts = ordered.map(([r, y]) => new THREE.Vector2(r, y));
  const geo = new THREE.LatheGeometry(pts, segments);
  geo.computeVertexNormals();
  return geo;
}

/** 原语 4：光滑三维曲线渐尖角饰/流线脊刃 (用于暗影机后掠双角、锐利流线面颊翼) */
function createSweptHorn(
  ctrlPoints: readonly [number, number, number][],
  radii: readonly number[],
  tubularSegs = 14,
  radialSegs = 8,
): THREE.BufferGeometry {
  const curve = new THREE.CatmullRomCurve3(
    ctrlPoints.map(([x, y, z]) => new THREE.Vector3(x, y, z)),
  );
  const frames = curve.computeFrenetFrames(tubularSegs, false);
  const positions: number[] = [];
  const indices: number[] = [];
  const ringStride = radialSegs + 1;

  for (let i = 0; i <= tubularSegs; i++) {
    const t = i / tubularSegs;
    const pt = curve.getPointAt(t);
    const N = frames.normals[i];
    const B = frames.binormals[i];

    // 沿控制点半径插值
    const fIdx = t * (radii.length - 1);
    const i0 = Math.floor(fIdx);
    const i1 = Math.min(radii.length - 1, i0 + 1);
    const frac = fIdx - i0;
    const rad = THREE.MathUtils.lerp(radii[i0], radii[i1], frac);

    for (let j = 0; j <= radialSegs; j++) {
      const a = (j / radialSegs) * Math.PI * 2;
      // 微扁平菱椭圆截面，更有刀锋流线凌厉感
      const cx = Math.cos(a) * rad * 1.18;
      const cy = Math.sin(a) * rad * 0.72;
      positions.push(
        pt.x + N.x * cx + B.x * cy,
        pt.y + N.y * cx + B.y * cy,
        pt.z + N.z * cx + B.z * cy,
      );
    }
  }

  for (let i = 0; i < tubularSegs; i++) {
    const rA = i * ringStride;
    const rB = (i + 1) * ringStride;
    for (let j = 0; j < radialSegs; j++) {
      const a = rA + j;
      const b = rB + j;
      const c = rB + j + 1;
      const d = rA + j + 1;
      indices.push(a, c, b, a, d, c);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/** 原语 5：光滑雕塑椭球体（用于珍珠白光滑航空头盔、深黑曲面面罩、饱满圆弧三角肌与关节球） */
function createSculptedSphere(
  rx: number,
  ry: number,
  rz: number,
  wSegs = 18,
  hSegs = 14,
): THREE.BufferGeometry {
  const geo = new THREE.SphereGeometry(1, wSegs, hSegs);
  geo.scale(rx, ry, rz);
  geo.computeVertexNormals();
  return geo;
}

/** 原语 6：流线圆角护甲片（仅用于极细目镜缝、能量导管、护指指节等精致贴片，绝不做大直角方块！） */
function createRoundedStrip(
  w: number,
  h: number,
  d: number,
  radius = 0.015,
): THREE.BufferGeometry {
  const r = Math.min(radius, w * 0.45, h * 0.45);
  const hw = w * 0.5;
  const hh = h * 0.5;
  const shape = new THREE.Shape();
  shape.moveTo(-hw + r, -hh);
  shape.lineTo(hw - r, -hh);
  shape.quadraticCurveTo(hw, -hh, hw, -hh + r);
  shape.lineTo(hw, hh - r);
  shape.quadraticCurveTo(hw, hh, hw - r, hh);
  shape.lineTo(-hw + r, hh);
  shape.quadraticCurveTo(-hw, hh, -hw, hh - r);
  shape.lineTo(-hw, -hh + r);
  shape.quadraticCurveTo(-hw, -hh, -hw + r, -hh);

  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: d,
    bevelEnabled: true,
    bevelThickness: Math.min(d * 0.35, 0.012),
    bevelSize: Math.min(d * 0.35, 0.012),
    bevelSegments: 2,
    curveSegments: 6,
  });
  geo.translate(0, 0, -d * 0.5);
  geo.computeVertexNormals();
  return geo;
}

/**
 * 单骨骼刚体零件收集器：同骨骼同材质自动 mergeGeometries 合批（完整保留平滑法线）
 * 严格遵循 P1-1 Bake-at-Build 顺序：`localScale -> rot -> pos -> bakeScale -> applyBoxTriplanarUV`；
 * 当 `bakeScale` 为单位 `{1, 1, 1}` 时跳过缩放，保证 `valkyrie` / `ronin` 0.0000m 零浮点漂移！
 */
class PartCollector {
  private readonly buckets = new Map<MaterialSlot, THREE.BufferGeometry[]>();
  private readonly bakeScale: readonly [number, number, number];
  private readonly hasBakeScale: boolean;

  constructor(bakeScale: readonly [number, number, number] = [1, 1, 1]) {
    this.bakeScale = bakeScale;
    this.hasBakeScale =
      Math.abs(bakeScale[0] - 1) > 1e-6 ||
      Math.abs(bakeScale[1] - 1) > 1e-6 ||
      Math.abs(bakeScale[2] - 1) > 1e-6;
  }

  public add(
    slot: MaterialSlot,
    geo: THREE.BufferGeometry,
    pos?: [number, number, number],
    rot?: [number, number, number],
    scale?: [number, number, number],
    preserveRound = false,
  ): void {
    const g = normalizeGeometry(geo);
    if (scale) g.scale(scale[0], scale[1], scale[2]);
    if (rot) {
      const m = new THREE.Matrix4().makeRotationFromEuler(
        new THREE.Euler(rot[0], rot[1], rot[2], 'XYZ'),
      );
      g.applyMatrix4(m);
    }
    if (preserveRound && this.hasBakeScale) {
      // 关节球窝/枢轴圆柱保持正圆，仅将其局部中心按 bakeScale 平移
      const [bx, by, bz] = this.bakeScale;
      const u = Math.sqrt(bx * bz);
      g.scale(u, u, u);
      if (pos) g.translate(pos[0] * bx, pos[1] * by, pos[2] * bz);
    } else {
      if (pos) g.translate(pos[0], pos[1], pos[2]);
      if (this.hasBakeScale) {
        g.scale(this.bakeScale[0], this.bakeScale[1], this.bakeScale[2]);
      }
    }
    applyBoxTriplanarUV(g, 1.15);

    let list = this.buckets.get(slot);
    if (!list) {
      list = [];
      this.buckets.set(slot, list);
    }
    list.push(g);
  }

  public buildInto(
    parent: THREE.Group,
    mats: MechaMaterialSet,
    castShadowSlots: ReadonlySet<MaterialSlot>,
    geoTracker: THREE.BufferGeometry[],
    tagAsVisualWeapon = false,
  ): void {
    for (const [slot, list] of this.buckets.entries()) {
      if (list.length === 0) continue;
      const merged = list.length === 1 ? list[0] : mergeGeometries(list, false);
      if (list.length > 1) {
        for (const g of list) g.dispose();
      }
      if (!merged) continue;

      geoTracker.push(merged);
      const mesh = new THREE.Mesh(merged, mats[slot]);
      mesh.castShadow = castShadowSlots.has(slot);
      mesh.receiveShadow =
        slot === 'primary' ||
        slot === 'frame' ||
        slot === 'accent' ||
        slot === 'silver' ||
        slot === 'visorGlass';
      if (tagAsVisualWeapon) {
        mesh.userData.isVisualWeapon = true;
      }
      parent.add(mesh);
    }
    this.buckets.clear();
  }
}

/** Recursively tag an Object3D subtree as visual-only protruding weapon/armor trim. */
function tagVisualWeaponTree(obj: THREE.Object3D): void {
  obj.userData.isVisualWeapon = true;
  obj.traverse((child) => {
    child.userData.isVisualWeapon = true;
  });
}

/** Check whether `obj` or any ancestor up to (inclusive) `stopAt` is tagged `isVisualWeapon`. */
function isVisualWeaponNode(obj: THREE.Object3D, stopAt?: THREE.Object3D): boolean {
  let cur: THREE.Object3D | null = obj;
  while (cur) {
    if (cur.userData && cur.userData.isVisualWeapon === true) return true;
    if (cur === stopAt) break;
    cur = cur.parent;
  }
  return false;
}

/**
 * 原语 7：锋利倒角翼刃/角饰多边形挤压体 (createAirfoilBlade)
 * 专为 V 型机翼分羽、吞燕锯齿推进翼、 kuwagata 大月牙角、斗篷段片与液压攻城钳爪而生。
 */
function createAirfoilBlade(
  outlineXY: readonly [number, number][],
  thickness: number,
  bevelSize = 0.012,
): THREE.BufferGeometry {
  const shape = new THREE.Shape();
  shape.moveTo(outlineXY[0][0], outlineXY[0][1]);
  for (let i = 1; i < outlineXY.length; i++) {
    shape.lineTo(outlineXY[i][0], outlineXY[i][1]);
  }
  shape.closePath();

  const bThick = Math.min(bevelSize, thickness * 0.42);
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: Math.max(0.004, thickness),
    bevelEnabled: bThick > 0.001,
    bevelThickness: bThick,
    bevelSize: Math.min(bevelSize * 0.85, 0.018),
    bevelSegments: 2,
    curveSegments: 4,
  });
  geo.translate(0, 0, -thickness * 0.5);
  geo.computeVertexNormals();
  return geo;
}

/**
 * 原语 8：单刃弧曲太刀/反曲长刃放样体 (createCurvedBladeGeo)
 * 沿 +Y 方向从 y=0 延伸至 y=length，带真实镐造 (shinogi) 五角截面与刀背弧度 (sori)：
 * - 刀背 (mune) 位于 +Z 侧，弧度沿 +Z 弯曲；
 * - 刃口 (ha) 位于 -Z 侧呈外凸锐锋。
 * 严格使用外法线绕序 `(a, d, c, a, c, b)`，并转为非索引平面高光以呈现凌厉锻钢镐线反光。
 */
function createCurvedBladeGeo(
  length: number,
  baseWidth: number,
  tipWidth: number,
  curveSori: number,
  thickness: number,
  segs = 18,
  edgeSign: 1 | -1 = -1,
): THREE.BufferGeometry {
  // 5-vertex closed diamond-backed cross-section per ring (CW/CCW handled by edgeSign)
  const positions: number[] = [];
  const pushTri = (
    ax: number, ay: number, az: number,
    bx: number, by: number, bz: number,
    cx: number, cy: number, cz: number,
  ) => {
    positions.push(ax, ay, az, bx, by, bz, cx, cy, cz);
  };

  const evalRing = (t: number): [number, number, number][] => {
    const y = t * length;
    // Tip taper (kissaki abrupt final 12%)
    const tipK = t < 0.88 ? 1.0 - (t / 0.88) * (1.0 - tipWidth / baseWidth) : (tipWidth / baseWidth) * Math.max(0.02, 1.0 - (t - 0.88) / 0.12);
    const width = baseWidth * tipK;
    const thick = thickness * (1.0 - t * 0.58);
    const halfT = Math.max(0.002, thick * 0.5);
    const sori = -edgeSign * curveSori * t * t;
    const backZ = sori - edgeSign * width * 0.34;
    const midZ = sori + edgeSign * width * 0.16;
    const edgeZ = sori + edgeSign * width * 0.66;
    if (edgeSign < 0) {
      return [
        [halfT, y, backZ],
        [halfT * 1.18, y, midZ],
        [0, y, edgeZ],
        [-halfT * 1.18, y, midZ],
        [-halfT, y, backZ],
      ];
    }
    return [
      [-halfT, y, backZ],
      [-halfT * 1.18, y, midZ],
      [0, y, edgeZ],
      [halfT * 1.18, y, midZ],
      [halfT, y, backZ],
    ];
  };

  let prev = evalRing(0);
  // Base cap (-Y outward)
  const bcx = 0, bcy = 0, bcz = (prev[0][2] + prev[2][2]) * 0.5;
  for (let j = 0; j < 5; j++) {
    const jn = (j + 1) % 5;
    pushTri(bcx, bcy, bcz, prev[j][0], prev[j][1], prev[j][2], prev[jn][0], prev[jn][1], prev[jn][2]);
  }

  for (let i = 1; i <= segs; i++) {
    const curr = evalRing(i / segs);
    for (let j = 0; j < 5; j++) {
      const jn = (j + 1) % 5;
      const a = prev[j];
      const d = prev[jn];
      const c = curr[jn];
      const b = curr[j];
      // Outward winding verified via cross product: (d-a) x (b-a) points radially outward
      pushTri(a[0], a[1], a[2], d[0], d[1], d[2], c[0], c[1], c[2]);
      pushTri(a[0], a[1], a[2], c[0], c[1], c[2], b[0], b[1], b[2]);
    }
    prev = curr;
  }

  // Tip cap (+Y outward)
  const tcx = 0, tcy = length, tcz = prev[2][2];
  for (let j = 0; j < 5; j++) {
    const jn = (j + 1) % 5;
    pushTri(tcx, tcy, tcz, prev[jn][0], prev[jn][1], prev[jn][2], prev[j][0], prev[j][1], prev[j][2]);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.computeVertexNormals();
  return geo;
}

/**
 * 原语 9：极细高饱和能量刃缘带 (createEdgeFilamentGeo)
 * 严格贴合 `createCurvedBladeGeo` 的刃口曲线 (ha)，形成极窄锐利的刀锋光条。
 */
function createEdgeFilamentGeo(
  length: number,
  baseWidth: number,
  tipWidth: number,
  curveSori: number,
  stripWidth = 0.014,
  stripThickness = 0.008,
  segs = 18,
  edgeSign: 1 | -1 = -1,
): THREE.BufferGeometry {
  const pts: [number, number, number][] = [];
  const rads: number[] = [];
  for (let i = 0; i <= segs; i++) {
    const t = i / segs;
    const y = t * length;
    const tipK = t < 0.88 ? 1.0 - (t / 0.88) * (1.0 - tipWidth / baseWidth) : (tipWidth / baseWidth) * Math.max(0.02, 1.0 - (t - 0.88) / 0.12);
    const width = baseWidth * tipK;
    const sori = -edgeSign * curveSori * t * t;
    const edgeZ = sori + edgeSign * (width * 0.66 + stripWidth * 0.25);
    pts.push([0, y, edgeZ]);
    rads.push(Math.max(0.003, stripThickness * (1 - t * 0.45)));
  }
  return createSweptHorn(pts, rads, segs, 6);
}

const SHADOW_SLOTS = new Set<MaterialSlot>([
  'primary',
  'frame',
  'accent',
  'silver',
  'visorGlass',
  'fistGlowMat',
]);

// ============================================================================
// 2. 15 关节仿生格斗骨骼定义 & 武术姿态数据结构
// ============================================================================

interface MechaBones {
  readonly root: THREE.Group;
  readonly pelvis: THREE.Group;
  readonly torso: THREE.Group;
  readonly head: THREE.Group;
  // 右臂 3 关节（肩 / 肘 / 铁拳）
  readonly rightShoulder: THREE.Group;
  readonly rightForearm: THREE.Group;
  readonly rightFist: THREE.Group;
  // 左臂 3 关节（肩 / 肘 / 铁拳）
  readonly leftShoulder: THREE.Group;
  readonly leftForearm: THREE.Group;
  readonly leftFist: THREE.Group;
  // 左腿 3 关节（髋 / 膝 / 踝）
  readonly leftHip: THREE.Group;
  readonly leftKnee: THREE.Group;
  readonly leftAnkle: THREE.Group;
  // 右腿 3 关节（髋 / 膝 / 踝）
  readonly rightHip: THREE.Group;
  readonly rightKnee: THREE.Group;
  readonly rightAnkle: THREE.Group;
  // 挂点锚点（精准对应双拳锋与胸口）
  readonly sockets: Record<MechaSocketName, THREE.Object3D>;
  /** 可选目镜中心锚点（供特写镜头与眼纹特效定位） */
  readonly visorSocket: THREE.Object3D;
}

interface PoseTarget {
  pelvisY: number;
  pelvisPitch: number;
  pelvisYaw: number;
  pelvisRoll: number;
  torsoPitch: number;
  torsoYaw: number;
  torsoRoll: number;
  headPitch: number;
  headYaw?: number;
  headRoll: number;
  // 右臂
  rShX: number;
  rShY: number;
  rShZ: number;
  rElX: number;
  rElY: number;
  rFistX: number;
  // 左臂
  lShX: number;
  lShY: number;
  lShZ: number;
  lElX: number;
  lElY: number;
  lFistX: number;
  // 左腿
  lLegX: number;
  lLegZ: number;
  lKneeX: number;
  lAnkleX: number;
  // 右腿
  rLegX: number;
  rLegZ: number;
  rKneeX: number;
  rAnkleX: number;
}

function damp(current: number, target: number, lambda: number, dt: number): number {
  return THREE.MathUtils.lerp(current, target, 1 - Math.exp(-lambda * dt));
}

function easeOutExpo(t: number): number {
  return t >= 1 ? 1 : 1 - Math.pow(2, -10 * t);
}

function easeInOutQuad(t: number): number {
  return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
}

function easeOutBack(t: number): number {
  const c1 = 1.45;
  const c3 = c1 + 1;
  return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
}

function createCombatStancePose(): PoseTarget {
  return {
    pelvisY: 1.82,
    pelvisPitch: 0.08,
    pelvisYaw: 0,
    pelvisRoll: 0,
    torsoPitch: 0.12,
    torsoYaw: -0.38, // 正架侧身 22°，左拳在前、右重拳蓄势护颌
    torsoRoll: 0,
    headPitch: -0.06,
    headRoll: 0,
    // 右重拳紧护右腮/下巴
    rShX: -0.68,
    rShY: 0.30,
    rShZ: 0.16,
    rElX: -1.88,
    rElY: 0.35,
    rFistX: 0.06,
    // 左前手刺拳架势护眉前
    lShX: -0.94,
    lShY: -0.24,
    lShZ: -0.14,
    lElX: -1.58,
    lElY: -0.32,
    lFistX: 0.06,
    // 左前脚微屈踏地，右后脚直挺蹬地平贴甲板（双脚高度差 < 0.02m！）
    lLegX: -0.34,
    lLegZ: 0.14,
    lKneeX: 0.48,
    lAnkleX: -0.22,
    rLegX: 0.12,
    rLegZ: -0.14,
    rKneeX: 0.14,
    rAnkleX: -0.34,
  };
}

// Shared impact track. Do not apply attack amplitude or tempo to contact poses:
// the back must reach the floor at the same point in every chassis' clip.
const guardPose = { ...createCombatStancePose(), headYaw: 0 };
const recoilPose = {
  ...guardPose, pelvisPitch: -0.42, torsoPitch: -0.34, torsoYaw: 0.16, headPitch: -0.24,
  rShX: -0.12, rShZ: -0.94, rElX: -0.62, lShX: -0.35, lShZ: 0.82, lElX: -0.75,
  lLegX: -0.78, lKneeX: 1.12, rLegX: -0.12, rKneeX: 0.72,
};
const downPose = {
  ...guardPose, pelvisY: 0.46, pelvisPitch: -1.49, pelvisRoll: 0.1,
  torsoPitch: -0.07, torsoYaw: 0.1, torsoRoll: 0.06,
  headPitch: 0.13, headRoll: -0.12, headYaw: 0.36,
  rShX: 0.23, rShY: -0.1, rShZ: -1.12, rElX: -0.36, rElY: -0.15,
  lShX: 0.06, lShY: 0.12, lShZ: 0.69, lElX: -0.44, lElY: 0.1,
  lLegX: -0.16, lLegZ: 0.19, lKneeX: 0.19, lAnkleX: 0.32,
  rLegX: -0.37, rLegZ: -0.28, rKneeX: 0.56, rAnkleX: 0.14,
};
const propPose = {
  ...downPose, pelvisPitch: -0.96, torsoPitch: 0.48, torsoYaw: 0.42,
  headPitch: 0.26, headYaw: -0.24, rShX: 0.85, rShZ: -0.48, rElX: -0.77,
  lShX: -1.18, lShZ: 0.18, lElX: -0.74,
  lLegX: -1.24, lKneeX: 1.38, rLegX: -0.85, rKneeX: 1.15,
};
const crouchPose = {
  ...guardPose, pelvisY: 1.04, pelvisPitch: 0.26, torsoPitch: 0.38, headPitch: -0.46,
  rShX: -0.28, rElX: -0.47, rShZ: -0.46, lShX: -1.22, lElX: -0.82,
  lLegX: -1.63, lKneeX: 1.84, lAnkleX: -0.55, rLegX: -0.72, rKneeX: 2.04,
};
const fallChannels = Object.keys(guardPose) as (keyof typeof guardPose)[];

function sampleFall(progress: number, recover: boolean): PoseTarget {
  const target = { ...guardPose };
  const mix = (from: typeof guardPose, to: typeof guardPose, weight: number) => {
    for (const key of fallChannels) target[key] = THREE.MathUtils.lerp(from[key], to[key], weight);
  };
  const p = recover ? progress : progress * 0.78;
  if (p < 0.1) {
    mix(guardPose, recoilPose, easeOutExpo(p / 0.1));
  } else if (p < 0.36) {
    const u = (p - 0.1) / 0.26;
    mix(recoilPose, downPose, u * u);
    target.lLegX -= Math.sin(Math.PI * u) * 0.56;
  } else if (!recover || p < 0.55) {
    Object.assign(target, downPose);
    const impact = Math.min(1, (p - 0.36) / 0.19);
    const rebound = Math.sin(impact * Math.PI) * (1 - impact);
    target.torsoPitch += rebound * 0.16;
    target.headPitch += rebound * 0.2;
    target.lLegX -= rebound * 0.46;
    target.rElX -= rebound * 0.48;
  } else if (p < 0.71) {
    mix(downPose, propPose, easeInOutQuad((p - 0.55) / 0.16));
  } else if (p < 0.86) {
    mix(propPose, crouchPose, easeInOutQuad((p - 0.71) / 0.15));
  } else {
    mix(crouchPose, guardPose, easeInOutQuad((p - 0.86) / 0.14));
  }
  return target;
}

// ============================================================================
// 3. MechaRig 实现 (IMechaRig)
// ============================================================================

interface FistExactMesh {
  /** Flat triangle vertices in fist-local space: [ax,ay,az, bx,by,bz, cx,cy,cz, ...] */
  readonly tris: Float32Array;
  /** Flat per-triangle AABBs in fist-local space: [minX,minY,minZ, maxX,maxY,maxZ, ...] */
  readonly triBounds: Float32Array;
  readonly triCount: number;
  /** Reordered triangle indices referenced by BVH leaves */
  readonly triOrder: Int32Array;
  /** Flat BVH node AABBs: 6 floats per node */
  readonly nodeBounds: Float32Array;
  /** >= 0: left child node index; < 0: leaf start offset in triOrder encoded as ~start */
  readonly nodeLeft: Int32Array;
  /** >= 0: right child node index; < 0: leaf triangle count encoded as ~count */
  readonly nodeRight: Int32Array;
  /** Root local AABB [minX,minY,minZ, maxX,maxY,maxZ] */
  readonly rootBounds: Float32Array;
}

class MechaRig implements IMechaRig {
  public readonly id: MechaId;
  public readonly root = new THREE.Group();

  private readonly def: MechaDef;
  private readonly bodyScale: BodyScale;
  private readonly limbRad: number;
  private readonly headScale: number;
  private readonly isUnitBodyScale: boolean;
  private readonly bones: MechaBones;
  private readonly fistSupportClouds: Record<'left' | 'right', Float32Array>;
  private readonly fistExactMeshes: Record<'left' | 'right', FistExactMesh>;
  private readonly bootSupportClouds: Record<'left' | 'right', Float32Array>;
  private readonly bodyGroundParts: ReadonlyArray<{ readonly bone: THREE.Object3D; readonly cloud: Float32Array }>;
  private readonly materials: MechaMaterialSet;
  /** 极小面积硬派格挡冲击偏转弧光（平时隐藏，彻底告别大泡泡护盾球！） */
  private readonly shieldMesh: THREE.Mesh;
  private readonly shieldMat: THREE.ShaderMaterial;
  /** 肩胛 + 脚跟极细微喷口气焰（平时 uThrust = 0 隐藏，冲刺/高跃短暂喷出） */
  private readonly thrusterFlames: THREE.Mesh[] = [];
  private readonly thrusterMat: THREE.ShaderMaterial;
  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly extraMaterials: THREE.Material[] = [];

  // v5.5 外挂视觉武装与次级骨骼引用（全部子网均标记 userData.isVisualWeapon = true，不污染接地与拳锋 BVH）
  private wingLeftGroup: THREE.Group | null = null;
  private wingRightGroup: THREE.Group | null = null;
  private bladeGroup: THREE.Group | null = null;
  private sayaGroup: THREE.Group | null = null;
  private bunkerSpikeGroup: THREE.Group | null = null;
  private clawFingerGroups: THREE.Group[] = [];
  private capeTailChains: THREE.Group[][] = [];
  private capeTailSegLen = 0.70;
  private sayaBaseRotX = 0.34;
  private curWingFlare = 0;
  private curBladeDrawX = -0.24;
  private curBladeDrawZ = 0;
  private curBunkerExt = 0;
  private curClawSpread = 0;

  private elapsedTime = 0;
  private localHitFlash = 0;
  private recoilJitterTime = 0;
  private recoilJitterStrength = 0;
  private localShieldHit = 0;
  private localParryFlash = 0;
  private overdriveOverride = false;
  private currentThrust = 0.0;
  private lastAction: ActionState = 'idle';
  private lastPoseId: InternalPoseId = 'idle_stance';

  private readonly tmpVec = new THREE.Vector3();
  private readonly tmpLocalDir = new THREE.Vector3();
  private readonly tmpQuat = new THREE.Quaternion();
  private readonly clashGoal = new THREE.Vector3();
  private readonly clashElbow = new THREE.Vector3();
  private readonly clashAxis = new THREE.Vector3();
  private readonly pose: PoseTarget = createCombatStancePose();

  constructor(idOrDef: MechaId | MechaDef, textures: ProceduralTexturePack) {
    this.def = typeof idOrDef === 'string' ? getMechaDef(idOrDef) : idOrDef;
    this.id = this.def.id;
    this.root.name = `Mecha_${this.id}`;

    const bs = this.def.assembly.bodyScale;
    this.bodyScale = bs;
    this.isUnitBodyScale =
      Math.abs(bs.width - 1) < 1e-6 &&
      Math.abs(bs.height - 1) < 1e-6 &&
      Math.abs(bs.depth - 1) < 1e-6;
    this.limbRad = this.isUnitBodyScale ? 1.0 : Math.sqrt(bs.width * bs.depth);
    this.headScale = this.isUnitBodyScale
      ? 1.0
      : Math.cbrt(bs.width * bs.height * bs.depth) * 0.5 + 0.5;

    this.materials = createMechaMaterialSet(this.def, textures);
    // Guarantee all 5 solid armor materials stay strictly zero-emissive
    const solidArmors = this.materials.armorMaterials;
    for (let i = 0; i < solidArmors.length; i++) {
      solidArmors[i].emissive.setHex(0x000000);
      solidArmors[i].emissiveIntensity = 0;
    }

    this.thrusterMat = createThrusterFlameMaterial(
      this.materials.colors.flameCoreHex,
      this.materials.colors.flameEdgeHex,
    );
    this.extraMaterials.push(this.thrusterMat);

    this.bones = this.buildBionicFighterSkeleton();
    this.pose.pelvisY = 1.82 * this.bodyScale.height;
    this.fistSupportClouds = {
      left: this.buildFistSupportCloud(this.bones.leftFist),
      right: this.buildFistSupportCloud(this.bones.rightFist),
    };
    this.fistExactMeshes = {
      left: this.buildFistExactMesh(this.bones.leftFist),
      right: this.buildFistExactMesh(this.bones.rightFist),
    };
    this.bootSupportClouds = {
      left: this.buildFistSupportCloud(this.bones.leftAnkle),
      right: this.buildFistSupportCloud(this.bones.rightAnkle),
    };
    this.bodyGroundParts = this.buildBodyGroundParts();

    // 彻底取消大泡泡护盾球！极小曲弧冲击闪光片同步适配 bodyScale，置于交叉小臂前方且平时隐藏！
    const arcRadius = 0.56 * this.limbRad;
    const arcHeight = 0.58 * this.bodyScale.height;
    const arcGeo = new THREE.CylinderGeometry(
      arcRadius,
      arcRadius,
      arcHeight,
      14,
      1,
      true,
      -Math.PI * 0.24,
      Math.PI * 0.48,
    );
    this.geometries.push(arcGeo);
    this.shieldMat = createEnergyShieldMaterial(this.materials.colors.shieldHex);
    this.extraMaterials.push(this.shieldMat);
    this.shieldMesh = new THREE.Mesh(arcGeo, this.shieldMat);
    this.shieldMesh.position.set(0, 2.38 * this.bodyScale.height, 0.34 * this.bodyScale.depth);
    this.shieldMesh.renderOrder = 12;
    this.shieldMesh.visible = false;
    this.root.add(this.shieldMesh);
  }

  private attachMicroThruster(
    parent: THREE.Group,
    pos: [number, number, number],
    rot: [number, number, number],
    radius = 0.045,
    length = 0.68,
    bakeScale: readonly [number, number, number] = [1, 1, 1],
  ): void {
    const geo = createThrusterFlameGeometry(radius, length);
    this.geometries.push(geo);
    const flame = new THREE.Mesh(geo, this.thrusterMat);
    flame.position.set(pos[0] * bakeScale[0], pos[1] * bakeScale[1], pos[2] * bakeScale[2]);
    flame.rotation.set(rot[0], rot[1], rot[2]);
    flame.visible = false;
    flame.renderOrder = 9;
    parent.add(flame);
    this.thrusterFlames.push(flame);
  }

  /**
   * 数据驱动 5 插槽模块化程序化机甲骨架装配（零外部资源、零 isRonin 硬编码）：
   * - `valkyrie` / `ronin`（bodyScale = {1,1,1}）保持 0.0000m 几何/材质/法线/挂点完全一致；
   * - `titan` / `phantom` 及任意第 5+ 台注册机甲自动按 assembly 5 插槽 + bodyScale 烘焙装配。
   */
  private buildBionicFighterSkeleton(): MechaBones {
    const asm = this.def.assembly;
    const trim: TrimMaterialRouting = asm.trimRouting;
    const sx = this.bodyScale.width;
    const sy = this.bodyScale.height;
    const sz = this.bodyScale.depth;
    const lr = this.limbRad;
    const hs = this.headScale;

    const torsoBake: readonly [number, number, number] = this.isUnitBodyScale ? [1, 1, 1] : [sx, sy, sz];
    const headBake: readonly [number, number, number] = this.isUnitBodyScale ? [1, 1, 1] : [hs, hs, hs];
    const limbBake: readonly [number, number, number] = this.isUnitBodyScale ? [1, 1, 1] : [lr, sy, lr];

    const pelvis = new THREE.Group();
    pelvis.position.set(0, 1.82 * sy, 0);
    this.root.add(pelvis);

    const torso = new THREE.Group();
    torso.position.set(0, 0.24 * sy, 0);
    pelvis.add(torso);

    const head = new THREE.Group();
    if (asm.headStyle === 'flat_siege') {
      // Lifted slightly forward/up so crimson cyclops visor reads cleanly from front 0° while still tucked between bunkers
      head.position.set(0, 1.08 * sy, 0.19 * sz);
    } else {
      head.position.set(0, 1.12 * sy, 0.03 * sz);
    }
    torso.add(head);

    // 宽肩倒三角健美比例（随 bodyScale.width / height 同步缩放枢纽，杜绝关节剪切！）
    const rightShoulder = new THREE.Group();
    rightShoulder.position.set(-0.54 * sx, 0.94 * sy, 0.0);
    torso.add(rightShoulder);

    const rightForearm = new THREE.Group();
    rightForearm.position.set(0, -0.64 * sy, 0.0);
    rightShoulder.add(rightForearm);

    const rightFist = new THREE.Group();
    rightFist.position.set(0, -0.58 * sy, 0.02 * lr);
    rightForearm.add(rightFist);

    const leftShoulder = new THREE.Group();
    leftShoulder.position.set(0.54 * sx, 0.94 * sy, 0.0);
    torso.add(leftShoulder);

    const leftForearm = new THREE.Group();
    leftForearm.position.set(0, -0.64 * sy, 0.0);
    leftShoulder.add(leftForearm);

    const leftFist = new THREE.Group();
    leftFist.position.set(0, -0.58 * sy, 0.02 * lr);
    leftForearm.add(leftFist);

    // 修长流线格斗双腿（总腿长 1.95 * sy，实零接地由 bootSupportClouds 精确保证）
    const leftHip = new THREE.Group();
    leftHip.position.set(0.22 * sx, -0.06 * sy, 0.0);
    pelvis.add(leftHip);

    const leftKnee = new THREE.Group();
    leftKnee.position.set(0, -0.90 * sy, 0.0);
    leftHip.add(leftKnee);

    const leftAnkle = new THREE.Group();
    leftAnkle.position.set(0, -0.84 * sy, 0.0);
    leftKnee.add(leftAnkle);

    const rightHip = new THREE.Group();
    rightHip.position.set(-0.22 * sx, -0.06 * sy, 0.0);
    pelvis.add(rightHip);

    const rightKnee = new THREE.Group();
    rightKnee.position.set(0, -0.90 * sy, 0.0);
    rightHip.add(rightKnee);

    const rightAnkle = new THREE.Group();
    rightAnkle.position.set(0, -0.84 * sy, 0.0);
    rightKnee.add(rightAnkle);

    // =========================================================================
    // (A) 仿生骨盆 & 紧致格斗胯甲 (Pelvis) — 完全由 trimRouting 驱动
    // =========================================================================
    {
      const c = new PartCollector(torsoBake);
      // 炭黑机械肌纤维骨盆核（光滑椭圆放样）
      c.add(
        'frame',
        createBionicLoft(
          [
            { y: -0.22, rx: 0.12, rz: 0.14 },
            { y: -0.10, rx: 0.28, rz: 0.20, frontScale: 1.08, backScale: 1.05 },
            { y: 0.08, rx: 0.34, rz: 0.22, frontScale: 1.05, backScale: 1.08 },
            { y: 0.24, rx: 0.28, rz: 0.19 },
          ],
          16,
        ),
      );

      // 流线前裆/后臀贴合装甲壳
      c.add(
        'primary',
        createThickArcShell(
          [
            { y: -0.22, rx: 0.11, rz: 0.16 },
            { y: -0.04, rx: 0.22, rz: 0.22, frontScale: 1.12 },
            { y: 0.16, rx: 0.30, rz: 0.23, frontScale: 1.06 },
          ],
          Math.PI * 0.26,
          Math.PI * 0.74,
          0.042,
          12,
        ),
      );
      c.add(
        'primary',
        createThickArcShell(
          [
            { y: -0.16, rx: 0.24, rz: 0.20, backScale: 1.14 },
            { y: 0.04, rx: 0.33, rz: 0.22, backScale: 1.16 },
            { y: 0.20, rx: 0.30, rz: 0.20, backScale: 1.06 },
          ],
          Math.PI * 1.18,
          Math.PI * 1.82,
          0.042,
          12,
        ),
      );

      // 左右紧致流线胯侧弧形护片 + 极细金属/光缝饰条
      for (const sideX of [-1, 1]) {
        const startA = sideX > 0 ? -Math.PI * 0.16 : Math.PI * 0.84;
        const endA = sideX > 0 ? Math.PI * 0.16 : Math.PI * 1.16;
        c.add(
          trim.pelvisSideSlot,
          createThickArcShell(
            [
              { y: -0.06, rx: 0.35, rz: 0.20 },
              { y: 0.12, rx: 0.36, rz: 0.21 },
              { y: 0.22, rx: 0.31, rz: 0.19 },
            ],
            startA,
            endA,
            0.036,
            8,
          ),
        );
        // 髋关节球窝金属枢轴（保持正圆）
        c.add(
          'silver',
          createSculptedSphere(0.11, 0.11, 0.11, 12, 10),
          [sideX * 0.22, -0.06, 0],
          undefined,
          undefined,
          true,
        );
        c.add(
          trim.trimLineSlot,
          createRoundedStrip(0.025, 0.18, 0.06, 0.008),
          [sideX * 0.35, 0.11, 0.06],
          [0.12, 0, sideX * -0.18],
        );
      }

      // 骨盆腰带中扣
      c.add(
        trim.beltBuckleSlot,
        createRoundedStrip(0.16, 0.085, 0.055, 0.02),
        [0, 0.15, 0.235],
        [-0.12, 0, 0],
      );

      c.buildInto(pelvis, this.materials, SHADOW_SLOTS, this.geometries);

      // Thickened heavy armored waist tassets / apron for juggernaut fortress frames
      if (asm.shoulderStyle === 'heavy_bulk' || asm.chestStyle === 'fortress_plate') {
        const w = new PartCollector([1, 1, 1]);
        // Heavy front codpiece / bulldozer skirt slab
        w.add('primary', createRoundedStrip(0.58 * sx * 0.72, 0.42, 0.14, 0.025), [0, -0.08 * sy, 0.28 * sz], [-0.14, 0, 0]);
        w.add('accent', createRoundedStrip(0.42, 0.14, 0.16, 0.02), [0, 0.14 * sy, 0.30 * sz], [-0.12, 0, 0]);
        // Thickened armored flank tassets cradling upper thighs
        for (const sideX of [-1, 1]) {
          w.add('primary', createRoundedStrip(0.16, 0.56, 0.62, 0.028), [sideX * (0.38 * sx + 0.06), -0.06 * sy, 0.0], [0, 0, sideX * -0.18]);
          w.add('accent', createRoundedStrip(0.18, 0.18, 0.56, 0.020), [sideX * (0.40 * sx + 0.08), 0.18 * sy, 0.0], [0, 0, sideX * -0.12]);
          w.add('primary', createRoundedStrip(0.32, 0.46, 0.14, 0.024), [sideX * 0.24 * sx, -0.10 * sy, -0.30 * sz], [0.16, 0, 0]);
        }
        w.buildInto(pelvis, this.materials, SHADOW_SLOTS, this.geometries, true);
      }

      // L-hip 2.10m angled matte-obsidian saya scabbard (-135° rear-left tilt, gold mouth & tip fittings)
      if (asm.forearmStyle === 'bracer_blade') {
        const saya = new THREE.Group();
        saya.name = 'SayaScabbard';
        // Mouth (koiguchi) near front-left waist, body sweeps rear-left (-Z / +X) diagonally down
        saya.position.set(0.38 * sx, 0.06 * sy, 0.28 * sz);
        this.sayaBaseRotX = 0.30;
        saya.rotation.set(this.sayaBaseRotX, -0.18, 0.0);
        const sc = new PartCollector([1, 1, 1]);
        // Main 2.10m curved matte-obsidian scabbard along -Z (mouth at z=0.06, tip at z=-2.04)
        sc.add(
          'primary',
          createCurvedBladeGeo(2.10, 0.115, 0.088, 0.10, 0.056, 16, 1),
          [0, 0.06, 0.0],
          [-Math.PI * 0.5, 0, 0],
        );
        // Gold koiguchi mouth collar + decorative sageo wrap band
        sc.add(
          'accent',
          createRoundedStrip(0.082, 0.155, 0.105, 0.016),
          [0, 0.0, 0.04],
        );
        sc.add(
          'accent',
          createRoundedStrip(0.084, 0.148, 0.14, 0.016),
          [0, -0.02, -0.44],
        );
        // Gold kurikata cord knob ring
        sc.add(
          'accent',
          createRoundedStrip(0.052, 0.068, 0.085, 0.014),
          [0.052, 0.01, -0.34],
        );
        // Gold kojiri chape tip fitting (follows gentle curve at z=-2.04)
        sc.add(
          'accent',
          createRoundedStrip(0.072, 0.125, 0.16, 0.016),
          [0, -0.105, -1.98],
          [-0.08, 0, 0],
        );
        sc.buildInto(saya, this.materials, SHADOW_SLOTS, this.geometries, true);
        tagVisualWeaponTree(saya);
        pelvis.add(saya);
        this.sayaGroup = saya;
      }
    }

    // =========================================================================
    // (B) 模块化胸腹甲 (`chestStyle`) + 脊背与微喷口 (`spineStyle`) (Torso)
    // =========================================================================
    {
      const c = new PartCollector(torsoBake);

      // 1. 仿生机械肌束核心躯干（slim_vector 收紧蜂腰，其它样式完全保持原曲线）
      const waistRx = asm.chestStyle === 'slim_vector' ? 0.175 : 0.24;
      const waistRz = asm.chestStyle === 'slim_vector' ? 0.138 : 0.175;
      const hipRx = asm.chestStyle === 'slim_vector' ? 0.21 : 0.26;
      c.add(
        'frame',
        createBionicLoft(
          [
            { y: 0.0, rx: hipRx, rz: asm.chestStyle === 'slim_vector' ? 0.155 : 0.18 },
            { y: 0.18, rx: waistRx, rz: waistRz, frontScale: 1.05, backScale: 1.02 },
            { y: 0.42, rx: 0.32, rz: 0.22, frontScale: 1.12, backScale: 1.08 },
            { y: 0.68, rx: 0.44, rz: 0.27, frontScale: 1.18, backScale: 1.14 },
            { y: 0.94, rx: 0.49, rz: 0.26, frontScale: 1.12, backScale: 1.10 },
            { y: 1.08, rx: 0.34, rz: 0.20, frontScale: 1.02, backScale: 1.06 },
            { y: 1.15, rx: 0.15, rz: 0.14 },
          ],
          20,
        ),
      );

      // 2. 胸腹模块分派（4 种 chestStyle）
      const chestStyle: ChestStyle = asm.chestStyle;
      switch (chestStyle) {
        case 'streamlined': {
          // 100% Valkyrie streamlined aero striker torso (untouched)
          for (const sideX of [-1, 1]) {
            const pStart = sideX > 0 ? Math.PI * 0.10 : Math.PI * 0.56;
            const pEnd = sideX > 0 ? Math.PI * 0.44 : Math.PI * 0.90;
            c.add(
              'primary',
              createThickArcShell(
                [
                  { y: 0.52, rx: 0.38, rz: 0.24, frontScale: 1.24 },
                  { y: 0.72, rx: 0.47, rz: 0.29, frontScale: 1.28 },
                  { y: 0.93, rx: 0.49, rz: 0.28, frontScale: 1.20 },
                  { y: 1.05, rx: 0.38, rz: 0.22, frontScale: 1.08 },
                ],
                pStart,
                pEnd,
                0.052,
                10,
              ),
            );
            c.add(
              'primary',
              createSweptHorn(
                [
                  [sideX * 0.08, 0.98, 0.24],
                  [sideX * 0.28, 1.02, 0.21],
                  [sideX * 0.46, 0.98, 0.08],
                ],
                [0.022, 0.028, 0.020],
                10,
                8,
              ),
            );
            c.add(
              trim.trimLineSlot,
              createSweptHorn(
                [
                  [sideX * 0.06, 0.56, 0.32],
                  [sideX * 0.24, 0.52, 0.27],
                  [sideX * 0.40, 0.60, 0.15],
                ],
                [0.011, 0.013, 0.009],
                8,
                6,
              ),
            );
          }
          c.add(
            'coreEmissive',
            createRoundedStrip(0.022, 0.22, 0.032, 0.008),
            [0, 0.76, 0.335],
            [-0.08, 0, 0],
          );
          for (let row = 0; row < 3; row++) {
            const y0 = 0.12 + row * 0.125;
            const wRx = 0.22 + row * 0.028;
            const dRz = 0.195 + row * 0.018;
            c.add(
              'primary',
              createThickArcShell(
                [
                  { y: y0, rx: wRx * 0.94, rz: dRz, frontScale: 1.16 },
                  { y: y0 + 0.095, rx: wRx, rz: dRz * 1.04, frontScale: 1.18 },
                ],
                Math.PI * 0.24,
                Math.PI * 0.76,
                0.034,
                10,
              ),
            );
          }
          c.add(
            'primary',
            createThickArcShell(
              [
                { y: 1.04, rx: 0.20, rz: 0.19 },
                { y: 1.14, rx: 0.18, rz: 0.18 },
              ],
              Math.PI * 0.85,
              Math.PI * 2.15,
              0.034,
              12,
            ),
          );
          break;
        }

        case 'angular_core': {
          // v5.5 Ronin (SPLIT from streamlined!): layered lamellar samurai cuirass (do) + obi wrap ridges
          // Angled overlapping chest lames with brushed gold fukurin edge trim
          for (let lame = 0; lame < 3; lame++) {
            const ly = 0.56 + lame * 0.145;
            const lRx = 0.44 + lame * 0.032;
            const lRz = 0.28 + lame * 0.014;
            c.add(
              'primary',
              createThickArcShell(
                [
                  { y: ly, rx: lRx * 0.96, rz: lRz, frontScale: 1.24 },
                  { y: ly + 0.13, rx: lRx, rz: lRz * 1.03, frontScale: 1.18 },
                ],
                Math.PI * 0.10,
                Math.PI * 0.90,
                0.056,
                14,
              ),
            );
            c.add(
              'accent',
              createThickArcShell(
                [
                  { y: ly - 0.008, rx: lRx * 0.98, rz: lRz + 0.012, frontScale: 1.24 },
                  { y: ly + 0.022, rx: lRx * 0.985, rz: lRz + 0.012, frontScale: 1.23 },
                ],
                Math.PI * 0.12,
                Math.PI * 0.88,
                0.044,
                12,
              ),
            );
          }
          // Raised angular muna-ita upper breastplate slab & gold collar straps
          c.add('primary', createRoundedStrip(0.56, 0.22, 0.11, 0.022), [0, 0.96, 0.275], [-0.24, 0, 0]);
          c.add('accent', createRoundedStrip(0.59, 0.044, 0.12, 0.012), [0, 1.04, 0.26], [-0.24, 0, 0]);
          for (const sideX of [-1, 1]) {
            c.add(
              'accent',
              createSweptHorn(
                [
                  [sideX * 0.12, 1.02, 0.24],
                  [sideX * 0.30, 1.06, 0.18],
                  [sideX * 0.46, 0.98, 0.02],
                ],
                [0.028, 0.032, 0.022],
                10,
                8,
              ),
            );
            // Vertical lamellar lacing straps (odoshi cords)
            c.add('accent', createRoundedStrip(0.038, 0.40, 0.042, 0.008), [sideX * 0.23, 0.72, 0.34], [-0.08, sideX * 0.26, 0]);
          }
          // Central gold kamon crest ridge + slim ember core pinhole
          c.add('accent', createRoundedStrip(0.088, 0.28, 0.062, 0.014), [0, 0.76, 0.35], [-0.08, 0, 0]);
          c.add('coreEmissive', createRoundedStrip(0.020, 0.18, 0.030, 0.006), [0, 0.76, 0.382], [-0.08, 0, 0]);
          // 3 distinct samurai obi sash wrap ridges around lower torso/waist
          for (let obi = 0; obi < 3; obi++) {
            const oy = 0.08 + obi * 0.125;
            const oRx = 0.245 + obi * 0.028;
            const oRz = 0.195 + obi * 0.020;
            c.add(
              obi === 1 ? 'accent' : 'primary',
              createThickArcShell(
                [
                  { y: oy, rx: oRx, rz: oRz, frontScale: 1.18, backScale: 1.12 },
                  { y: oy + 0.095, rx: oRx * 1.03, rz: oRz * 1.04, frontScale: 1.20, backScale: 1.12 },
                ],
                Math.PI * 0.06,
                Math.PI * 1.94,
                0.042,
                16,
              ),
            );
          }
          // High lacquered samurai throat-guard collar (nodowa)
          c.add(
            'accent',
            createThickArcShell(
              [
                { y: 1.04, rx: 0.22, rz: 0.20 },
                { y: 1.15, rx: 0.20, rz: 0.19 },
              ],
              Math.PI * 0.80,
              Math.PI * 2.20,
              0.040,
              12,
            ),
          );
          break;
        }

        case 'fortress_plate': {
          // 赤铸泰坦堡垒重胸盾：厚重前倾胸甲 + 中央重工防撞胸梁 + 沉嵌双熔岩散热格栅 + 高耸防爆护领
          for (const sideX of [-1, 1]) {
            const pStart = sideX > 0 ? Math.PI * 0.08 : Math.PI * 0.53;
            const pEnd = sideX > 0 ? Math.PI * 0.47 : Math.PI * 0.92;
            c.add(
              'primary',
              createThickArcShell(
                [
                  { y: 0.48, rx: 0.40, rz: 0.26, frontScale: 1.32 },
                  { y: 0.72, rx: 0.50, rz: 0.32, frontScale: 1.38 },
                  { y: 0.95, rx: 0.52, rz: 0.31, frontScale: 1.28 },
                  { y: 1.08, rx: 0.42, rz: 0.24, frontScale: 1.14 },
                ],
                pStart,
                pEnd,
                0.068,
                10,
              ),
            );
            // 锁骨厚重防撞铁梁
            c.add(
              'accent',
              createSweptHorn(
                [
                  [sideX * 0.10, 1.02, 0.27],
                  [sideX * 0.32, 1.06, 0.22],
                  [sideX * 0.50, 1.00, 0.06],
                ],
                [0.032, 0.038, 0.028],
                10,
                8,
              ),
            );
            // 外挂斜切反应装甲胸块
            c.add(
              'accent',
              createRoundedStrip(0.18, 0.16, 0.055, 0.018),
              [sideX * 0.26, 0.80, 0.39],
              [-0.18, sideX * 0.34, sideX * -0.08],
            );
          }
          // 中央锻铁胸梁 + 深嵌双条熔岩橙散热核心缝（克制高对比，零全身发光）
          c.add(
            'accent',
            createThickArcShell(
              [
                { y: 0.54, rx: 0.22, rz: 0.33, frontScale: 1.22 },
                { y: 0.94, rx: 0.24, rz: 0.36, frontScale: 1.20 },
              ],
              Math.PI * 0.34,
              Math.PI * 0.66,
              0.054,
              8,
            ),
          );
          c.add('coreEmissive', createRoundedStrip(0.14, 0.022, 0.028, 0.006), [0, 0.79, 0.435], [-0.08, 0, 0]);
          c.add('coreEmissive', createRoundedStrip(0.12, 0.020, 0.028, 0.006), [0, 0.70, 0.425], [-0.08, 0, 0]);
          // 2 段宽厚重装腹盾
          for (let row = 0; row < 2; row++) {
            const y0 = 0.11 + row * 0.17;
            c.add(
              'primary',
              createThickArcShell(
                [
                  { y: y0, rx: 0.27 + row * 0.035, rz: 0.22 + row * 0.02, frontScale: 1.24 },
                  { y: y0 + 0.14, rx: 0.30 + row * 0.035, rz: 0.24 + row * 0.02, frontScale: 1.26 },
                ],
                Math.PI * 0.20,
                Math.PI * 0.80,
                0.050,
                10,
              ),
            );
          }
          // 高耸厚壁防爆护喉重领
          c.add(
            'accent',
            createThickArcShell(
              [
                { y: 1.04, rx: 0.25, rz: 0.23 },
                { y: 1.18, rx: 0.23, rz: 0.22 },
              ],
              Math.PI * 0.78,
              Math.PI * 2.22,
              0.048,
              12,
            ),
          );
          break;
        }

        case 'slim_vector': {
          // 苍刃幻影纤细矢量胸甲：紧凑 V 型倒三角分段甲 + 双斜切导流槽 + 极细量子纵缝 + 4 段纤腹甲
          for (const sideX of [-1, 1]) {
            const pStart = sideX > 0 ? Math.PI * 0.12 : Math.PI * 0.56;
            const pEnd = sideX > 0 ? Math.PI * 0.44 : Math.PI * 0.88;
            c.add(
              'primary',
              createThickArcShell(
                [
                  { y: 0.54, rx: 0.36, rz: 0.23, frontScale: 1.20 },
                  { y: 0.76, rx: 0.46, rz: 0.27, frontScale: 1.26 },
                  { y: 0.96, rx: 0.48, rz: 0.26, frontScale: 1.18 },
                  { y: 1.07, rx: 0.36, rz: 0.20, frontScale: 1.06 },
                ],
                pStart,
                pEnd,
                0.038,
                10,
              ),
            );
            // V 型锐切金属深钴导流脊
            c.add(
              'accent',
              createSweptHorn(
                [
                  [sideX * 0.04, 0.58, 0.32],
                  [sideX * 0.24, 0.78, 0.30],
                  [sideX * 0.45, 0.98, 0.12],
                ],
                [0.016, 0.022, 0.014],
                10,
                6,
              ),
            );
            // 极细量子青 V 翼光槽
            c.add(
              'coreEmissive',
              createSweptHorn(
                [
                  [sideX * 0.05, 0.62, 0.335],
                  [sideX * 0.22, 0.80, 0.315],
                  [sideX * 0.38, 0.94, 0.18],
                ],
                [0.008, 0.010, 0.007],
                8,
                6,
              ),
            );
          }
          // 细长量子纵缝核心
          c.add(
            'coreEmissive',
            createRoundedStrip(0.016, 0.28, 0.028, 0.006),
            [0, 0.77, 0.33],
            [-0.10, 0, 0],
          );
          // 4 段精细窄腹甲（蜂腰收窄，侧腰大面积露出深海暗蓝肌束）
          for (let row = 0; row < 4; row++) {
            const y0 = 0.10 + row * 0.102;
            const wRx = 0.165 + row * 0.025;
            const dRz = 0.150 + row * 0.018;
            c.add(
              'primary',
              createThickArcShell(
                [
                  { y: y0, rx: wRx * 0.92, rz: dRz, frontScale: 1.15 },
                  { y: y0 + 0.075, rx: wRx, rz: dRz * 1.03, frontScale: 1.16 },
                ],
                Math.PI * 0.28,
                Math.PI * 0.72,
                0.028,
                10,
              ),
            );
          }
          c.add(
            'accent',
            createThickArcShell(
              [
                { y: 1.05, rx: 0.19, rz: 0.18 },
                { y: 1.14, rx: 0.17, rz: 0.17 },
              ],
              Math.PI * 0.88,
              Math.PI * 2.12,
              0.028,
              12,
            ),
          );
          break;
        }
      }

      // 3. 脊背与微喷口模块分派（4 种 spineStyle；微喷口位置同步乘 torsoBake 防埋胸/悬空！）
      const spineStyle: SpineStyle = asm.spineStyle;
      switch (spineStyle) {
        case 'titanium_violet': {
          // 100% Valkyrie dorsal V-wing pack (untouched)
          for (const sideX of [-1, 1]) {
            const bStart = sideX > 0 ? Math.PI * 1.56 : Math.PI * 1.08;
            const bEnd = sideX > 0 ? Math.PI * 1.92 : Math.PI * 1.44;
            c.add(
              'primary',
              createThickArcShell(
                [
                  { y: 0.48, rx: 0.36, rz: 0.24, backScale: 1.22 },
                  { y: 0.72, rx: 0.46, rz: 0.29, backScale: 1.28 },
                  { y: 0.96, rx: 0.46, rz: 0.27, backScale: 1.18 },
                ],
                bStart,
                bEnd,
                0.048,
                10,
              ),
            );
            c.add(
              'silver',
              createLathePart(
                [
                  [0.038, -0.09],
                  [0.048, -0.05],
                  [0.056, 0.0],
                ],
                10,
              ),
              [sideX * 0.20, 0.80, -0.32],
              [0.42, 0, sideX * 0.14],
            );
            this.attachMicroThruster(
              torso,
              [sideX * 0.20, 0.74, -0.34],
              [0.42, 0, sideX * 0.14],
              0.042,
              0.66,
              torsoBake,
            );
          }
          for (let v = 0; v < 5; v++) {
            const y = 0.18 + v * 0.16;
            const z = -0.21 - Math.sin((v / 4) * Math.PI) * 0.08;
            c.add('silver', createSculptedSphere(0.045, 0.052, 0.045, 10, 8), [0, y, z]);
          }
          c.add(
            'coreEmissive',
            createRoundedStrip(0.016, 0.52, 0.022, 0.006),
            [0, 0.56, -0.285],
          );

          // v5.5 Valkyrie twin dorsal V-wings (span ~3.10m, dihedral +32°, swept back 0.85m, split 2-feather notch)
          const wingGroup = new THREE.Group();
          wingGroup.name = 'ValkyrieWings';
          torso.add(wingGroup);
          const createValkWing = (sideX: 1 | -1): THREE.Group => {
            const wg = new THREE.Group();
            wg.position.set(sideX * 0.18 * sx, 0.82 * sy, -0.28 * sz);
            wg.rotation.y = sideX * 0.52;
            const wc = new PartCollector([1, 1, 1]);
            wc.add('accent', createRoundedStrip(0.22, 0.30, 0.18, 0.022), [sideX * 0.06, 0.0, 0.0]);
            wc.add('silver', new THREE.CylinderGeometry(0.065, 0.065, 0.22, 12), [sideX * 0.04, 0.04, 0.02], [Math.PI * 0.5, 0, 0]);
            const primaryPts: [number, number][] = sideX > 0
              ? [[0.0, 0.08], [1.58, 1.00], [1.46, 0.72], [0.58, 0.18], [0.06, -0.06]]
              : [[0.0, 0.08], [-0.06, -0.06], [-0.58, 0.18], [-1.46, 0.72], [-1.58, 1.00]];
            wc.add('primary', createAirfoilBlade(primaryPts, 0.062, 0.016));
            const sparPts: [number, number][] = sideX > 0
              ? [[0.02, 0.11], [1.34, 0.92], [1.26, 0.80], [0.06, 0.02]]
              : [[0.02, 0.11], [-0.06, 0.02], [-1.26, 0.80], [-1.34, 0.92]];
            wc.add('accent', createAirfoilBlade(sparPts, 0.074, 0.012), [0, 0.01, 0.015]);
            wc.add(
              'coreEmissive',
              createSweptHorn(
                [
                  [sideX * 0.08, 0.08, 0.04],
                  [sideX * 0.78, 0.50, 0.032],
                  [sideX * 1.48, 0.92, 0.015],
                ],
                [0.012, 0.014, 0.007],
                10,
                6,
              ),
            );
            const lowerPts: [number, number][] = sideX > 0
              ? [[0.06, -0.10], [0.46, -0.02], [1.06, 0.24], [0.92, 0.02], [0.18, -0.24]]
              : [[0.06, -0.10], [-0.18, -0.24], [-0.92, 0.02], [-1.06, 0.24], [-0.46, -0.02]];
            wc.add('primary', createAirfoilBlade(lowerPts, 0.050, 0.014), [0, 0, -0.02]);
            wc.add(
              'secondaryEmissive',
              createSweptHorn(
                [
                  [sideX * 0.14, -0.12, 0.01],
                  [sideX * 0.96, 0.18, -0.01],
                ],
                [0.010, 0.006],
                8,
                6,
              ),
            );
            wc.buildInto(wg, this.materials, SHADOW_SLOTS, this.geometries, true);
            tagVisualWeaponTree(wg);
            return wg;
          };
          this.wingLeftGroup = createValkWing(1);
          this.wingRightGroup = createValkWing(-1);
          wingGroup.add(this.wingLeftGroup, this.wingRightGroup);
          tagVisualWeaponTree(wingGroup);
          break;
        }

        case 'gold_crest': {
          // v5.5 Ronin (SPLIT from titanium_violet!): samurai dorsal spine crest + twin vertical sashimono stabilizer fins (no wide wings!)
          for (const sideX of [-1, 1]) {
            const bStart = sideX > 0 ? Math.PI * 1.56 : Math.PI * 1.08;
            const bEnd = sideX > 0 ? Math.PI * 1.92 : Math.PI * 1.44;
            c.add(
              'primary',
              createThickArcShell(
                [
                  { y: 0.48, rx: 0.36, rz: 0.24, backScale: 1.22 },
                  { y: 0.72, rx: 0.46, rz: 0.29, backScale: 1.28 },
                  { y: 0.96, rx: 0.46, rz: 0.27, backScale: 1.18 },
                ],
                bStart,
                bEnd,
                0.048,
                10,
              ),
            );
            c.add(
              'silver',
              createLathePart(
                [
                  [0.038, -0.09],
                  [0.048, -0.05],
                  [0.056, 0.0],
                ],
                10,
              ),
              [sideX * 0.20, 0.80, -0.32],
              [0.42, 0, sideX * 0.14],
            );
            this.attachMicroThruster(
              torso,
              [sideX * 0.20, 0.74, -0.34],
              [0.42, 0, sideX * 0.14],
              0.042,
              0.66,
              torsoBake,
            );
          }
          // Stepped samurai dorsal spine crest with gold vertebrae & central armored keel
          for (let v = 0; v < 5; v++) {
            const y = 0.18 + v * 0.17;
            const z = -0.22 - Math.sin((v / 4) * Math.PI) * 0.09;
            c.add('accent', createRoundedStrip(0.088, 0.068, 0.088, 0.014), [0, y, z]);
          }
          const rc = new PartCollector([1, 1, 1]);
          // Raised vertical armored sashimono rack pylons flanking the central gold keel
          rc.add('primary', createAirfoilBlade([[-0.03, 0.28], [0.05, 0.28], [0.22, 1.38], [0.08, 1.52], [-0.04, 1.06]], 0.048, 0.010), [0, 0, -0.32], [0, Math.PI * 0.5, 0]);
          rc.add('accent', createRoundedStrip(0.056, 0.96, 0.048, 0.010), [0, 0.92, -0.44], [-0.14, 0, 0]);
          // Twin tall narrow vertical sashimono-style stabilizer fins (compact X width, soaring vertically!)
          for (const sideX of [-1, 1]) {
            const finXY: [number, number][] = [
              [0.0, 0.0],
              [0.08, 0.06],
              [0.24, 0.96],
              [0.12, 1.24],
              [-0.04, 0.74],
            ];
            rc.add(
              'primary',
              createAirfoilBlade(finXY, 0.036, 0.008),
              [sideX * 0.26, 0.64, -0.36],
              [-0.12, Math.PI * 0.5 + sideX * -0.18, sideX * -0.10],
            );
            rc.add(
              'accent',
              createRoundedStrip(0.046, 0.68, 0.044, 0.008),
              [sideX * 0.28, 1.18, -0.48],
              [-0.16, 0, sideX * -0.10],
            );
            rc.add(
              'coreEmissive',
              createSweptHorn(
                [[sideX * 0.27, 0.76, -0.42], [sideX * 0.33, 1.66, -0.58]],
                [0.008, 0.004],
                8,
                6,
              ),
            );
          }
          rc.buildInto(torso, this.materials, SHADOW_SLOTS, this.geometries, true);
          break;
        }

        case 'dual_exhaust': {
          // 赤铸泰坦：双耸立熔炉重排气管 (+1.35m 高出肩领, Ø0.38m 喇叭管, ±12° 外撇, 铰接防雨翻盖, 内嵌微红炉口环)
          for (const sideX of [-1, 1]) {
            const bStart = sideX > 0 ? Math.PI * 1.54 : Math.PI * 1.06;
            const bEnd = sideX > 0 ? Math.PI * 1.94 : Math.PI * 1.46;
            c.add(
              'primary',
              createThickArcShell(
                [
                  { y: 0.44, rx: 0.38, rz: 0.26, backScale: 1.28 },
                  { y: 0.74, rx: 0.48, rz: 0.31, backScale: 1.34 },
                  { y: 0.98, rx: 0.48, rz: 0.28, backScale: 1.24 },
                ],
                bStart,
                bEnd,
                0.062,
                10,
              ),
            );
            // 下方强化推力微喷口（平时隐藏，冲刺/重砸爆发）
            c.add(
              'silver',
              createLathePart(
                [
                  [0.048, -0.10],
                  [0.062, -0.05],
                  [0.072, 0.0],
                ],
                10,
              ),
              [sideX * 0.23, 0.72, -0.36],
              [0.48, 0, sideX * 0.12],
            );
            this.attachMicroThruster(
              torso,
              [sideX * 0.23, 0.65, -0.39],
              [0.48, 0, sideX * 0.12],
              0.052,
              0.72,
              torsoBake,
            );
          }
          // 工业脊柱横向散热鳍（5 片）
          for (let v = 0; v < 5; v++) {
            const y = 0.22 + v * 0.15;
            const z = -0.25 - Math.sin((v / 4) * Math.PI) * 0.10;
            c.add('accent', createRoundedStrip(0.18, 0.046, 0.072, 0.014), [0, y, z]);
          }

          // v5.5 Towering furnace exhaust stacks — each stack, collar, hinge bracket, lid & recessed torus inside ONE local group!
          const manifold = new PartCollector([1, 1, 1]);
          manifold.add('primary', createRoundedStrip(1.18, 0.72, 0.52, 0.032), [0, 0.86 * sy, -0.44 * sz]);
          manifold.add('accent', createRoundedStrip(1.24, 0.18, 0.58, 0.022), [0, 1.06 * sy, -0.44 * sz]);
          manifold.buildInto(torso, this.materials, SHADOW_SLOTS, this.geometries, true);

          for (const sideX of [-1, 1]) {
            const baseX = sideX * 0.44;
            const baseY = 1.05 * sy;
            const baseZ = -0.58;
            const cantZ = sideX * -0.21; // ±12° outboard flare
            const stackTop = 1.48;

            const stackGroup = new THREE.Group();
            stackGroup.name = `TitanExhaust_${sideX > 0 ? 'L' : 'R'}`;
            stackGroup.position.set(baseX, baseY, baseZ);
            stackGroup.rotation.set(-0.08, 0, cantZ);

            const sc = new PartCollector([1, 1, 1]);
            // Main Ø0.38m flared smokestack barrel
            sc.add(
              'accent',
              createLathePart(
                [
                  [0.165, -0.30],
                  [0.190, 0.0],
                  [0.190, 1.12],
                  [0.235, 1.34],
                  [0.242, stackTop],
                  [0.185, stackTop],
                  [0.175, 1.24],
                ],
                16,
              ),
            );
            // Perforated steel heat-shield clamp collars
            sc.add('silver', createLathePart([[0.212, 0.28], [0.212, 0.42]], 14));
            sc.add('silver', createLathePart([[0.212, 0.88], [0.212, 1.02]], 14));
            // Structural brace strut connecting pipe into dorsal manifold
            sc.add('frame', createRoundedStrip(0.14, 0.56, 0.28, 0.015), [sideX * -0.06, -0.10, 0.16]);
            // Real hinge knuckle bracket arm mounted directly to the rear flared rim (zero gap!)
            sc.add('silver', createRoundedStrip(0.10, 0.14, 0.075, 0.012), [0, stackTop - 0.02, -0.228]);
            // Silver hinge axle pin across the bracket knuckle
            sc.add('silver', new THREE.CylinderGeometry(0.028, 0.028, 0.18, 10), [0, stackTop + 0.032, -0.235], [0, 0, Math.PI * 0.5]);
            // Recessed glowing red furnace rim strictly INSIDE the barrel wall (y = stackTop - 0.14)
            sc.add('coreEmissive', new THREE.TorusGeometry(0.168, 0.016, 6, 18), [0, stackTop - 0.14, 0], [Math.PI * 0.5, 0, 0]);
            sc.buildInto(stackGroup, this.materials, SHADOW_SLOTS, this.geometries, true);

            // Hinged rain-flap lid pivoted directly on the hinge axle pin (zero daylight gap!)
            const flapPivot = new THREE.Group();
            flapPivot.position.set(0, stackTop + 0.032, -0.235);
            flapPivot.rotation.set(-0.48, 0, 0);
            const fc = new PartCollector([1, 1, 1]);
            // Connecting hinge tab extending from axle pin into lid edge
            fc.add('silver', createRoundedStrip(0.09, 0.046, 0.11, 0.008), [0, 0.0, 0.04]);
            fc.add('accent', new THREE.CylinderGeometry(0.242, 0.242, 0.040, 16), [0, 0.012, 0.235]);
            fc.buildInto(flapPivot, this.materials, SHADOW_SLOTS, this.geometries, true);
            stackGroup.add(flapPivot);

            tagVisualWeaponTree(stackGroup);
            torso.add(stackGroup);
          }
          break;
        }

        case 'thruster_fins': {
          // 苍刃幻影：高耸吞燕三羽锯齿推进翼 (翼展 ~4.80m, 高出肩领 +1.45m) + 双段 2.80m 动感缎带尾羽
          for (const sideX of [-1, 1]) {
            const bStart = sideX > 0 ? Math.PI * 1.56 : Math.PI * 1.08;
            const bEnd = sideX > 0 ? Math.PI * 1.92 : Math.PI * 1.44;
            c.add(
              'primary',
              createThickArcShell(
                [
                  { y: 0.50, rx: 0.35, rz: 0.23, backScale: 1.20 },
                  { y: 0.74, rx: 0.45, rz: 0.27, backScale: 1.25 },
                  { y: 0.96, rx: 0.45, rz: 0.25, backScale: 1.15 },
                ],
                bStart,
                bEnd,
                0.040,
                10,
              ),
            );
            // 主/副四联极细微喷口（平时完全隐藏，冲刺瞬闪拉出细锐青焰）
            c.add(
              'silver',
              createLathePart(
                [
                  [0.030, -0.08],
                  [0.040, -0.04],
                  [0.048, 0.0],
                ],
                10,
              ),
              [sideX * 0.20, 0.78, -0.31],
              [0.46, 0, sideX * 0.16],
            );
            this.attachMicroThruster(
              torso,
              [sideX * 0.20, 0.72, -0.34],
              [0.46, 0, sideX * 0.16],
              0.034,
              0.62,
              torsoBake,
            );
            this.attachMicroThruster(
              torso,
              [sideX * 0.28, 0.82, -0.48],
              [0.54, 0, sideX * 0.22],
              0.028,
              0.52,
              torsoBake,
            );
          }
          // 极细流线背脊量子中线
          for (let v = 0; v < 4; v++) {
            const y = 0.20 + v * 0.18;
            const z = -0.21 - Math.sin((v / 3) * Math.PI) * 0.07;
            c.add('silver', createSculptedSphere(0.036, 0.044, 0.036, 10, 8), [0, y, z]);
          }
          c.add('coreEmissive', createRoundedStrip(0.014, 0.54, 0.020, 0.005), [0, 0.56, -0.28]);

          // v5.5 Tall swept swallow-tail thruster wings (span ~4.80m, +1.45m above collar, 3 serrated aero-feathers/side)
          const pWingGroup = new THREE.Group();
          pWingGroup.name = 'PhantomSwallowWings';
          torso.add(pWingGroup);
          const createPhantomWing = (sideX: 1 | -1): THREE.Group => {
            const wg = new THREE.Group();
            wg.position.set(sideX * 0.16 * sx, 0.86 * sy, -0.28 * sz);
            wg.rotation.y = sideX * 0.34;
            const wc = new PartCollector([1, 1, 1]);
            // Compact swept dorsal pylon
            wc.add('accent', createRoundedStrip(0.20, 0.36, 0.16, 0.02), [sideX * 0.08, -0.02, 0.0], [0, 0, sideX * -0.18]);
            // Feather 1 (tall swallow-tail primary: +1.76m above pivot -> +1.45m above collar; 2.40m half-span -> 4.80m total)
            const f1: [number, number][] = sideX > 0
              ? [[0.0, 0.10], [2.40, 1.78], [2.16, 1.42], [1.46, 0.96], [0.76, 0.38], [0.06, -0.02]]
              : [[0.0, 0.10], [-0.06, -0.02], [-0.76, 0.38], [-1.46, 0.96], [-2.16, 1.42], [-2.40, 1.78]];
            wc.add('accent', createAirfoilBlade(f1, 0.048, 0.012));
            wc.add(
              'coreEmissive',
              createSweptHorn(
                [[sideX * 0.06, 0.10, 0.032], [sideX * 1.18, 0.90, 0.028], [sideX * 2.34, 1.74, 0.012]],
                [0.011, 0.012, 0.006],
                12,
                6,
              ),
            );
            // Feather 2 (mid serrated feather separated by open daylight notch)
            const f2: [number, number][] = sideX > 0
              ? [[0.06, -0.06], [1.86, 0.98], [1.62, 0.68], [0.84, 0.24], [0.12, -0.16]]
              : [[0.06, -0.06], [-0.12, -0.16], [-0.84, 0.24], [-1.62, 0.68], [-1.86, 0.98]];
            wc.add('primary', createAirfoilBlade(f2, 0.040, 0.010), [0, 0, -0.018]);
            wc.add(
              'coreEmissive',
              createSweptHorn(
                [[sideX * 0.12, -0.06, 0.014], [sideX * 1.78, 0.94, 0.004]],
                [0.009, 0.005],
                10,
                6,
              ),
            );
            // Feather 3 (lower razor aero-feather)
            const f3: [number, number][] = sideX > 0
              ? [[0.10, -0.20], [1.26, 0.28], [1.06, 0.04], [0.22, -0.32]]
              : [[0.10, -0.20], [-0.22, -0.32], [-1.06, 0.04], [-1.26, 0.28]];
            wc.add('accent', createAirfoilBlade(f3, 0.036, 0.009), [0, 0, -0.032]);
            // Downward stabilizer fin prong
            const fd: [number, number][] = sideX > 0
              ? [[0.04, -0.26], [0.58, -0.78], [0.40, -0.82], [0.02, -0.44]]
              : [[0.04, -0.26], [-0.02, -0.44], [-0.40, -0.82], [-0.58, -0.78]];
            wc.add('primary', createAirfoilBlade(fd, 0.032, 0.008), [0, 0, -0.02]);
            wc.buildInto(wg, this.materials, SHADOW_SLOTS, this.geometries, true);
            tagVisualWeaponTree(wg);
            return wg;
          };
          this.wingLeftGroup = createPhantomWing(1);
          this.wingRightGroup = createPhantomWing(-1);
          pWingGroup.add(this.wingLeftGroup, this.wingRightGroup);
          tagVisualWeaponTree(pWingGroup);

          // v5.5 Twin articulated 2.80m flowing wide S-curve ribbon/cape tails (4 × 0.70m segments per side)
          // Angled outward with gentle +Z face yaw so BOTH ribbons read wide & unmistakable from 0° front silhouette!
          this.capeTailChains = [];
          this.capeTailSegLen = 0.70;
          const restRotZ = [0.48, 0.22, -0.24, -0.14];
          const restRotX = [0.30, 0.16, -0.14, 0.12];
          for (const sideX of [-1, 1]) {
            const chain: THREE.Group[] = [];
            let parentObj: THREE.Object3D = torso;
            for (let s = 0; s < 4; s++) {
              const seg = new THREE.Group();
              seg.name = `CapeTail_${sideX > 0 ? 'L' : 'R'}_${s}`;
              if (s === 0) {
                seg.position.set(sideX * 0.38 * sx, 0.70 * sy, -0.34 * sz);
                seg.rotation.set(restRotX[s], sideX * 0.20, sideX * restRotZ[s]);
              } else {
                seg.position.set(0, -this.capeTailSegLen, 0);
                seg.rotation.set(restRotX[s], 0, sideX * restRotZ[s]);
              }
              const wTop = 0.48 - s * 0.075;
              const wBot = s === 3 ? 0.20 : 0.48 - (s + 1) * 0.075;
              const tc = new PartCollector([1, 1, 1]);
              // Graceful wide ribbon with bold swallow-tail notch at final tip
              const ribbonXY: [number, number][] = s === 3
                ? [
                  [-wTop * 0.5, 0.02],
                  [wTop * 0.5, 0.02],
                  [wBot * 0.58, -this.capeTailSegLen - 0.06],
                  [0, -this.capeTailSegLen + 0.14],
                  [-wBot * 0.58, -this.capeTailSegLen - 0.06],
                ]
                : [
                  [-wTop * 0.5, 0.02],
                  [wTop * 0.5, 0.02],
                  [wBot * 0.5, -this.capeTailSegLen - 0.02],
                  [-wBot * 0.5, -this.capeTailSegLen - 0.02],
                ];
              tc.add('accent', createAirfoilBlade(ribbonXY, 0.024, 0.005));
              // Thin cyan outer ribbon edge filament framing cloth width
              tc.add(
                'coreEmissive',
                createSweptHorn(
                  [[sideX * (wTop * 0.48), 0.0, 0.015], [sideX * (wBot * 0.48), -this.capeTailSegLen, 0.012]],
                  [0.008, s === 3 ? 0.004 : 0.007],
                  6,
                  6,
                ),
              );
              tc.buildInto(seg, this.materials, SHADOW_SLOTS, this.geometries, true);
              tagVisualWeaponTree(seg);
              parentObj.add(seg);
              chain.push(seg);
              parentObj = seg;
            }
            this.capeTailChains.push(chain);
          }
          break;
        }
      }

      c.buildInto(torso, this.materials, SHADOW_SLOTS, this.geometries);
    }

    // =========================================================================
    // (C) 模块化头雕插槽 (`headStyle`: 4 种迥异程序化头雕) (Head)
    // =========================================================================
    let visorLocalPos: readonly [number, number, number] = [0, 0.295, 0.245];
    {
      const c = new PartCollector(headBake);

      // 机械仿生颈肌柱（全头雕共享）
      c.add(
        'frame',
        createLathePart(
          [
            [0.125, -0.02],
            [0.105, 0.08],
            [0.115, 0.18],
          ],
          14,
        ),
      );

      const headStyle: HeadStyle = asm.headStyle;
      switch (headStyle) {
        case 'horned_samurai': {
          // 100% 精确复刻 v4.x Ronin 黑金暗影双角头盔
          visorLocalPos = [0, 0.295, 0.220];
          c.add(
            'primary',
            createBionicLoft(
              [
                { y: 0.13, rx: 0.11, rz: 0.14, oz: 0.02 },
                { y: 0.21, rx: 0.155, rz: 0.20, oz: 0.01, frontScale: 1.12, backScale: 1.15 },
                { y: 0.32, rx: 0.175, rz: 0.23, oz: -0.02, frontScale: 1.06, backScale: 1.24 },
                { y: 0.42, rx: 0.145, rz: 0.20, oz: -0.05, backScale: 1.22 },
                { y: 0.48, rx: 0.06, rz: 0.10, oz: -0.06 },
              ],
              18,
            ),
          );
          c.add('visorGlass', createSculptedSphere(0.142, 0.11, 0.14, 14, 10), [0, 0.27, 0.10]);
          c.add(
            'primary',
            createBionicLoft(
              [
                { y: 0.13, rx: 0.075, rz: 0.11, oz: 0.09 },
                { y: 0.20, rx: 0.125, rz: 0.15, oz: 0.08 },
                { y: 0.25, rx: 0.135, rz: 0.14, oz: 0.07 },
              ],
              12,
            ),
          );
          c.add('accent', createRoundedStrip(0.022, 0.11, 0.04, 0.008), [0, 0.19, 0.215], [0.22, 0, 0]);
          for (const sideX of [-1, 1]) {
            c.add(
              'coreEmissive',
              createRoundedStrip(0.088, 0.018, 0.022, 0.006),
              [sideX * 0.066, 0.295, 0.218],
              [-0.08, sideX * -0.34, sideX * 0.22],
            );
            c.add(
              'accent',
              createSweptHorn(
                [
                  [0, 0.325, 0.232],
                  [sideX * 0.09, 0.345, 0.205],
                  [sideX * 0.165, 0.335, 0.08],
                ],
                [0.012, 0.015, 0.010],
                8,
                6,
              ),
            );
            c.add(
              'primary',
              createSweptHorn(
                [
                  [sideX * 0.115, 0.36, 0.08],
                  [sideX * 0.175, 0.45, -0.06],
                  [sideX * 0.225, 0.56, -0.24],
                  [sideX * 0.245, 0.64, -0.38],
                ],
                [0.042, 0.032, 0.020, 0.004],
                14,
                8,
              ),
            );
            c.add(
              'accent',
              createSweptHorn(
                [
                  [sideX * 0.112, 0.375, 0.105],
                  [sideX * 0.172, 0.468, -0.04],
                  [sideX * 0.222, 0.578, -0.22],
                ],
                [0.011, 0.012, 0.005],
                10,
                6,
              ),
            );
            c.add(
              'accent',
              createSweptHorn(
                [
                  [sideX * 0.155, 0.24, 0.10],
                  [sideX * 0.175, 0.26, -0.04],
                  [sideX * 0.145, 0.29, -0.16],
                ],
                [0.016, 0.018, 0.008],
                8,
                6,
              ),
            );
          }
          c.add(
            'accent',
            createSweptHorn(
              [
                [0, 0.34, 0.22],
                [0, 0.465, 0.05],
                [0, 0.48, -0.15],
              ],
              [0.014, 0.018, 0.008],
              10,
              6,
            ),
          );

          // v5.5 Wide-brimmed kabuto saucer (Ø 1.55m × 0.24m) + dramatic crescent kuwagata horns (+0.65m tall, 1.25m tip span)
          {
            const hc = new PartCollector([1, 1, 1]);
            // Closed double-wall kabuto saucer dome: Ø 1.55m (r=0.775), height 0.24m (y=0.33 .. 0.57)
            hc.add(
              'primary',
              createLathePart(
                [
                  [0.18, 0.36],
                  [0.52, 0.35],
                  [0.755, 0.33],
                  [0.775, 0.345],
                  [0.745, 0.385],
                  [0.44, 0.47],
                  [0.19, 0.56],
                  [0.08, 0.57],
                ],
                28,
              ),
              [0, 0.02, -0.02],
            );
            // Brushed gold kabuto saucer outer rim ring & crown finial
            hc.add(
              'accent',
              new THREE.TorusGeometry(0.768, 0.016, 8, 32),
              [0, 0.365, -0.02],
              [Math.PI * 0.5, 0, 0],
            );
            hc.add(
              'accent',
              createLathePart([[0.09, 0.56], [0.16, 0.58], [0.06, 0.62]], 16),
              [0, 0.01, -0.02],
            );
            // Swept crescent kuwagata horns (+0.65m tall above crown -> y=1.13m, 1.25m tip span -> x=±0.625m)
            for (const sideX of [-1, 1]) {
              const hornPts: [number, number][] = sideX > 0
                ? [
                  [0.03, 0.42],
                  [0.24, 0.46],
                  [0.46, 0.62],
                  [0.59, 0.86],
                  [0.625, 1.13],
                  [0.51, 0.90],
                  [0.34, 0.68],
                  [0.12, 0.52],
                  [0.02, 0.48],
                ]
                : [
                  [-0.03, 0.42],
                  [-0.02, 0.48],
                  [-0.12, 0.52],
                  [-0.34, 0.68],
                  [-0.51, 0.90],
                  [-0.625, 1.13],
                  [-0.59, 0.86],
                  [-0.46, 0.62],
                  [-0.24, 0.46],
                ];
              hc.add(
                'accent',
                createAirfoilBlade(hornPts, 0.034, 0.010),
                [0, 0.0, 0.24],
                [0.20, 0, 0],
              );
            }
            // Gold maedate central crest jewel
            hc.add('accent', createRoundedStrip(0.11, 0.14, 0.065, 0.018), [0, 0.48, 0.27], [0.22, 0, 0]);
            hc.add('coreEmissive', createRoundedStrip(0.036, 0.062, 0.026, 0.008), [0, 0.485, 0.312], [0.22, 0, 0]);
            hc.buildInto(head, this.materials, SHADOW_SLOTS, this.geometries, true);
          }
          break;
        }

        case 'aero_helmet': {
          // 100% 精确复刻 v4.x Valkyrie 珍珠白光滑封闭航空头盔
          visorLocalPos = [0, 0.295, 0.245];
          c.add(
            'primary',
            createBionicLoft(
              [
                { y: 0.12, rx: 0.115, rz: 0.14, oz: 0.01 },
                { y: 0.20, rx: 0.155, rz: 0.195, oz: 0.0, frontScale: 1.06, backScale: 1.12 },
                { y: 0.31, rx: 0.178, rz: 0.225, oz: -0.015, frontScale: 1.04, backScale: 1.22 },
                { y: 0.42, rx: 0.152, rz: 0.205, oz: -0.035, backScale: 1.20 },
                { y: 0.485, rx: 0.085, rz: 0.12, oz: -0.04 },
                { y: 0.50, rx: 0.02, rz: 0.03, oz: -0.04 },
              ],
              22,
            ),
          );
          c.add(
            'visorGlass',
            createSculptedSphere(0.156, 0.132, 0.155, 20, 14),
            [0, 0.285, 0.092],
            [0.08, 0, 0],
          );
          c.add(
            'primary',
            createThickArcShell(
              [
                { y: 0.13, rx: 0.12, rz: 0.155, frontScale: 1.12 },
                { y: 0.19, rx: 0.158, rz: 0.195, frontScale: 1.10 },
              ],
              Math.PI * 0.14,
              Math.PI * 0.86,
              0.032,
              14,
            ),
          );
          c.add(
            'secondaryEmissive',
            createSweptHorn(
              [
                [-0.105, 0.305, 0.208],
                [-0.045, 0.295, 0.244],
                [0.0, 0.292, 0.252],
                [0.045, 0.295, 0.244],
                [0.105, 0.305, 0.208],
              ],
              [0.007, 0.009, 0.008, 0.009, 0.007],
              12,
              6,
            ),
          );
          for (const sideX of [-1, 1]) {
            c.add(
              'frame',
              createLathePart(
                [
                  [0.0, 0],
                  [0.058, 0.005],
                  [0.052, 0.028],
                  [0.0, 0.032],
                ],
                14,
              ),
              [sideX * 0.165, 0.29, -0.01],
              [0, 0, sideX * -Math.PI * 0.5],
            );
            c.add(
              'coreEmissive',
              new THREE.TorusGeometry(0.040, 0.007, 6, 16),
              [sideX * 0.192, 0.29, -0.01],
              [0, Math.PI * 0.5, 0],
            );
          }
          break;
        }

        case 'flat_siege': {
          // v5.5 赤铸泰坦：低矮宽厚平顶碉堡装甲穹顶盔，前倾深埋于巨型肩盾之间
          visorLocalPos = [0, 0.215, 0.280];
          c.add(
            'primary',
            createBionicLoft(
              [
                { y: 0.08, rx: 0.205, rz: 0.225, oz: 0.02 },
                { y: 0.17, rx: 0.255, rz: 0.275, oz: 0.01, frontScale: 1.12, backScale: 1.14 },
                { y: 0.27, rx: 0.265, rz: 0.280, oz: 0.0, frontScale: 1.12, backScale: 1.16 },
                { y: 0.34, rx: 0.235, rz: 0.245, oz: -0.01 },
                { y: 0.355, rx: 0.205, rz: 0.210, oz: -0.01 }, // 标志性宽平碉堡顶板
              ],
              16,
            ),
          );
          // 压眉外突防爆重额甲
          c.add(
            'accent',
            createThickArcShell(
              [
                { y: 0.23, rx: 0.265, rz: 0.282, frontScale: 1.22 },
                { y: 0.335, rx: 0.248, rz: 0.262, frontScale: 1.18 },
              ],
              Math.PI * 0.10,
              Math.PI * 0.90,
              0.056,
              12,
            ),
          );
          // 深嵌暗黑玻璃目镜槽 + 炽烈单条水平熔岩扫描光缝
          c.add('visorGlass', createSculptedSphere(0.215, 0.062, 0.175, 16, 10), [0, 0.205, 0.135]);
          c.add('coreEmissive', createRoundedStrip(0.26, 0.020, 0.026, 0.006), [0, 0.210, 0.295]);
          // 重装下颌防爆面罩
          c.add(
            'primary',
            createThickArcShell(
              [
                { y: 0.08, rx: 0.205, rz: 0.235, frontScale: 1.20 },
                { y: 0.18, rx: 0.255, rz: 0.275, frontScale: 1.18 },
              ],
              Math.PI * 0.12,
              Math.PI * 0.88,
              0.052,
              12,
            ),
          );
          for (const sideX of [-1, 1]) {
            c.add('accent', createRoundedStrip(0.068, 0.14, 0.22, 0.016), [sideX * 0.265, 0.19, 0.02]);
            c.add(
              'silver',
              new THREE.CylinderGeometry(0.032, 0.032, 0.14, 10),
              [sideX * 0.165, 0.06, 0.04],
              [0.14, 0, sideX * -0.18],
            );
          }
          break;
        }

        case 'sharp_ninja': {
          // 苍刃幻影尖锐楔形疾风面甲：锐前鼻 + 后掠战机双耳翼 + V 型量子青复眼
          visorLocalPos = [0, 0.290, 0.240];
          c.add(
            'primary',
            createBionicLoft(
              [
                { y: 0.13, rx: 0.10, rz: 0.14, oz: 0.02 },
                { y: 0.22, rx: 0.145, rz: 0.205, oz: 0.01, frontScale: 1.24, backScale: 1.16 },
                { y: 0.33, rx: 0.165, rz: 0.235, oz: -0.02, frontScale: 1.16, backScale: 1.32 },
                { y: 0.43, rx: 0.128, rz: 0.205, oz: -0.06, backScale: 1.30 },
                { y: 0.48, rx: 0.045, rz: 0.095, oz: -0.08 },
              ],
              18,
            ),
          );
          // 倾斜流线深蓝黑光学面罩 + 下巴尖收面罩
          c.add(
            'visorGlass',
            createSculptedSphere(0.142, 0.105, 0.165, 16, 12),
            [0, 0.285, 0.105],
            [0.14, 0, 0],
          );
          c.add(
            'accent',
            createBionicLoft(
              [
                { y: 0.125, rx: 0.062, rz: 0.115, oz: 0.10 },
                { y: 0.21, rx: 0.112, rz: 0.155, oz: 0.09, frontScale: 1.18 },
                { y: 0.25, rx: 0.125, rz: 0.145, oz: 0.08 },
              ],
              12,
            ),
          );
          // V 型锐利量子青复眼与后掠双战机耳翼
          for (const sideX of [-1, 1]) {
            c.add(
              'coreEmissive',
              createSweptHorn(
                [
                  [0, 0.275, 0.256],
                  [sideX * 0.068, 0.298, 0.236],
                  [sideX * 0.132, 0.318, 0.168],
                ],
                [0.008, 0.011, 0.006],
                10,
                6,
              ),
            );
            // 锐直后掠双耳翼（明显区别于浪人弯角，更具高速隐身战机感）
            c.add(
              'accent',
              createSweptHorn(
                [
                  [sideX * 0.155, 0.29, 0.04],
                  [sideX * 0.195, 0.36, -0.12],
                  [sideX * 0.230, 0.44, -0.32],
                ],
                [0.030, 0.022, 0.004],
                12,
                6,
              ),
            );
            c.add(
              'coreEmissive',
              createSweptHorn(
                [
                  [sideX * 0.162, 0.285, 0.02],
                  [sideX * 0.200, 0.355, -0.14],
                  [sideX * 0.228, 0.425, -0.29],
                ],
                [0.007, 0.008, 0.003],
                8,
                6,
              ),
            );
          }
          // 头顶纤细银色气动脊线
          c.add(
            'silver',
            createSweptHorn(
              [
                [0, 0.34, 0.22],
                [0, 0.465, 0.02],
                [0, 0.475, -0.20],
              ],
              [0.012, 0.015, 0.006],
              10,
              6,
            ),
          );
          // v5.5 Twin swept 0.55m razor ninja ear-antennae (tagged isVisualWeapon = true)
          {
            const ac = new PartCollector([1, 1, 1]);
            for (const sideX of [-1, 1]) {
              const earPts: [number, number][] = [
                [0.0, -0.02],
                [0.56, 0.34],
                [0.44, 0.18],
                [0.08, -0.06],
              ];
              ac.add(
                'accent',
                createAirfoilBlade(earPts, 0.022, 0.006),
                [sideX * 0.145 * hs, 0.31 * hs, 0.04 * hs],
                [0.0, Math.PI * 0.5 - sideX * 0.26, sideX * 0.06],
              );
              ac.add(
                'coreEmissive',
                createSweptHorn(
                  [
                    [sideX * 0.15 * hs, 0.315 * hs, 0.03 * hs],
                    [sideX * 0.29 * hs, 0.62 * hs, -0.44 * hs],
                  ],
                  [0.007, 0.003],
                  8,
                  6,
                ),
              );
            }
            ac.buildInto(head, this.materials, SHADOW_SLOTS, this.geometries, true);
          }
          break;
        }
      }

      c.buildInto(head, this.materials, SHADOW_SLOTS, this.geometries);
    }

    // =========================================================================
    // (D) 左右模块化双臂 (`shoulderStyle` + `forearmStyle`) & 重装格斗铁拳
    // =========================================================================
    const shoulderStyle: ShoulderStyle = asm.shoulderStyle;
    const forearmStyle: ForearmStyle = asm.forearmStyle;

    const buildBionicArm = (
      side: 'right' | 'left',
      shoulder: THREE.Group,
      forearm: THREE.Group,
      fist: THREE.Group,
    ) => {
      const sideX = side === 'left' ? 1 : -1;
      const shStart = sideX > 0 ? -Math.PI * 0.34 : Math.PI * 0.66;
      const shEnd = sideX > 0 ? Math.PI * 0.34 : Math.PI * 1.34;

      // --- 1. 肩部与上臂 (`shoulderStyle`) ---
      {
        const c = new PartCollector(limbBake);
        // 肩关节暗色球窝 + 枢轴环（保持正圆）
        c.add('frame', createSculptedSphere(0.145, 0.145, 0.145, 14, 12), [0, 0, 0]);
        c.add(
          trim.trimLineSlot,
          new THREE.TorusGeometry(0.138, 0.010, 6, 18),
          [sideX * -0.05, 0.0, 0],
          [0, Math.PI * 0.5, 0],
        );

        switch (shoulderStyle) {
          case 'sleek_pauldrons': {
            c.add(
              'primary',
              createThickArcShell(
                [
                  { y: -0.22, rx: 0.165, rz: 0.155 },
                  { y: -0.04, rx: 0.205, rz: 0.185 },
                  { y: 0.12, rx: 0.175, rz: 0.160 },
                  { y: 0.19, rx: 0.095, rz: 0.095, ox: sideX * -0.04 },
                ],
                shStart,
                shEnd,
                0.042,
                12,
              ),
            );
            c.add(
              trim.trimLineSlot,
              createSweptHorn(
                [
                  [sideX * 0.15, -0.17, 0.12],
                  [sideX * 0.21, -0.19, 0.0],
                  [sideX * 0.15, -0.17, -0.12],
                ],
                [0.010, 0.013, 0.010],
                8,
                6,
              ),
            );
            break;
          }

          case 'layered_blade': {
            // v5.5 Asymmetric Ronin shoulders: L-shoulder massive 3-tier sode shield (0.95×1.10×0.42m), R-shoulder stripped sleek (0.48×0.50×0.52m)
            if (side === 'left') {
              // Compact inner mount shell
              c.add(
                'primary',
                createThickArcShell(
                  [
                    { y: -0.20, rx: 0.165, rz: 0.155 },
                    { y: 0.02, rx: 0.195, rz: 0.175 },
                    { y: 0.18, rx: 0.115, rz: 0.110, ox: -0.04 },
                  ],
                  shStart,
                  shEnd,
                  0.042,
                  10,
                ),
              );
              const sc = new PartCollector([1, 1, 1]);
              // 3 overlapping tiered vertical sode shield slabs (total: 0.95m Z × 1.10m Y × 0.42m X feel)
              for (let tier = 0; tier < 3; tier++) {
                const ty = 0.14 - tier * 0.36;
                const flareX = 0.24 + tier * 0.055;
                const depthZ = 0.95 - tier * 0.07;
                const tierH = 0.40;
                const tiltZ = -0.16 - tier * 0.05;
                sc.add(
                  'primary',
                  createRoundedStrip(0.14, tierH, depthZ, 0.024),
                  [flareX, ty, 0.0],
                  [0, 0, tiltZ],
                );
                // Gold beveled horizontal lacing rib + twin vertical odoshi straps
                sc.add(
                  'accent',
                  createRoundedStrip(0.175, 0.068, depthZ + 0.03, 0.014),
                  [flareX + 0.012, ty + tierH * 0.36, 0.0],
                  [0, 0, tiltZ],
                );
                for (const szOff of [-0.26, 0.26]) {
                  sc.add(
                    'accent',
                    createRoundedStrip(0.17, tierH * 0.72, 0.052, 0.010),
                    [flareX + 0.016, ty - 0.02, szOff],
                    [0, 0, tiltZ],
                  );
                }
              }
              // Inner structural bracket joining shoulder socket to massive sode stack
              sc.add('frame', createRoundedStrip(0.28, 0.38, 0.42, 0.02), [0.16, 0.04, 0.0]);
              sc.buildInto(shoulder, this.materials, SHADOW_SLOTS, this.geometries, true);
            } else {
              // R-shoulder stripped sleek (0.48×0.50×0.52m) for clean iaido draw clearance!
              c.add(
                'primary',
                createThickArcShell(
                  [
                    { y: -0.20, rx: 0.16, rz: 0.155 },
                    { y: -0.02, rx: 0.195, rz: 0.185 },
                    { y: 0.15, rx: 0.155, rz: 0.155 },
                    { y: 0.22, rx: 0.095, rz: 0.095, ox: 0.03 },
                  ],
                  shStart,
                  shEnd,
                  0.038,
                  12,
                ),
              );
              c.add('accent', createRoundedStrip(0.042, 0.16, 0.38, 0.012), [-0.21, 0.04, 0.0], [0, 0, 0.18]);
              c.add(
                trim.trimLineSlot,
                createSweptHorn(
                  [[-0.14, -0.16, 0.11], [-0.20, -0.17, 0.0], [-0.14, -0.16, -0.11]],
                  [0.010, 0.012, 0.010],
                  8,
                  6,
                ),
              );
            }
            break;
          }

          case 'heavy_bulk': {
            // v5.5 赤铸泰坦：双侧巨型方正掩体重盾肩甲 (1.25×1.45×1.10m 体量感 + 斜切防撞加强肋)
            const hbStart = sideX > 0 ? -Math.PI * 0.42 : Math.PI * 0.58;
            const hbEnd = sideX > 0 ? Math.PI * 0.42 : Math.PI * 1.42;
            c.add(
              'primary',
              createThickArcShell(
                [
                  { y: -0.26, rx: 0.21, rz: 0.20 },
                  { y: -0.02, rx: 0.26, rz: 0.24 },
                  { y: 0.18, rx: 0.23, rz: 0.21 },
                  { y: 0.25, rx: 0.15, rz: 0.14, ox: sideX * -0.03 },
                ],
                hbStart,
                hbEnd,
                0.056,
                12,
              ),
            );
            const bc = new PartCollector([1, 1, 1]);
            // Slightly outboard & lower (-0.16m height, steeper sloped glacis) so Titan's lifted head & crimson visor read cleanly from front 0°!
            const baseX = sideX * 0.56;
            bc.add('primary', createRoundedStrip(0.74, 1.20, 1.18, 0.045), [baseX, -0.06, 0.0], [0, 0, sideX * -0.06]);
            // Steeper sloped top glacis angled away from the head
            bc.add('accent', createRoundedStrip(0.80, 0.22, 1.22, 0.032), [baseX + sideX * 0.02, 0.52, 0.0], [0, 0, sideX * 0.28]);
            // Lower reinforced skirt bumper
            bc.add('accent', createRoundedStrip(0.80, 0.20, 1.20, 0.028), [baseX + sideX * 0.03, -0.64, 0.0], [0, 0, sideX * -0.10]);
            // 3 vertical beveled steel bunker ribs across outer wall
            for (let r = -1; r <= 1; r++) {
              bc.add(
                'accent',
                createRoundedStrip(0.14, 0.94, 0.16, 0.020),
                [baseX + sideX * 0.35, -0.06, r * 0.34],
                [0, 0, sideX * -0.06],
              );
              // Front & rear beveled armor lugs
              bc.add('silver', createRoundedStrip(0.52, 0.11, 0.10, 0.016), [baseX, 0.06 + r * 0.24, 0.59]);
            }
            // Tiny recessed crimson hazard slit on outboard face
            bc.add('coreEmissive', createRoundedStrip(0.03, 0.042, 0.60, 0.008), [baseX + sideX * 0.395, 0.22, 0.0], [0, 0, sideX * -0.06]);
            // Heavy frame bracket anchoring bunker shield to shoulder core
            bc.add('frame', createRoundedStrip(0.36, 0.50, 0.54, 0.024), [sideX * 0.22, -0.04, 0.0]);
            bc.buildInto(shoulder, this.materials, SHADOW_SLOTS, this.geometries, true);
            break;
          }

          case 'wing_fin': {
            // 苍刃幻影上掠翼状切风肩甲：紧凑肩壳 + 双片后上掠刀锋翼鳍 + 极细量子青光槽
            c.add(
              'primary',
              createThickArcShell(
                [
                  { y: -0.20, rx: 0.155, rz: 0.148 },
                  { y: -0.04, rx: 0.182, rz: 0.168 },
                  { y: 0.10, rx: 0.155, rz: 0.145 },
                  { y: 0.16, rx: 0.088, rz: 0.088, ox: sideX * -0.03 },
                ],
                shStart,
                shEnd,
                0.032,
                12,
              ),
            );
            // 主切风上掠肩翼
            c.add(
              'accent',
              createSweptHorn(
                [
                  [sideX * 0.12, 0.06, 0.06],
                  [sideX * 0.24, 0.16, -0.06],
                  [sideX * 0.35, 0.28, -0.22],
                ],
                [0.042, 0.030, 0.005],
                12,
                6,
              ),
            );
            // 下副切风翼片 + 量子青导流细缝
            c.add(
              'primary',
              createSweptHorn(
                [
                  [sideX * 0.16, -0.08, 0.04],
                  [sideX * 0.26, -0.02, -0.08],
                  [sideX * 0.32, 0.06, -0.20],
                ],
                [0.028, 0.020, 0.004],
                10,
                6,
              ),
            );
            c.add(
              'coreEmissive',
              createSweptHorn(
                [
                  [sideX * 0.15, 0.04, 0.04],
                  [sideX * 0.25, 0.14, -0.08],
                  [sideX * 0.33, 0.24, -0.20],
                ],
                [0.008, 0.009, 0.004],
                8,
                6,
              ),
            );
            break;
          }
        }

        // 仿生上臂肌纤维与外甲 + 肘关节双轴金属枢纽（全样式共享）
        c.add(
          'frame',
          createBionicLoft(
            [
              { y: -0.62, rx: 0.095, rz: 0.10 },
              { y: -0.44, rx: 0.125, rz: 0.135, frontScale: 1.12, backScale: 1.08 },
              { y: -0.24, rx: 0.135, rz: 0.145, frontScale: 1.10 },
              { y: -0.08, rx: 0.125, rz: 0.125 },
            ],
            14,
          ),
        );
        c.add(
          'primary',
          createThickArcShell(
            [
              { y: -0.54, rx: 0.115, rz: 0.118 },
              { y: -0.34, rx: 0.145, rz: 0.148 },
              { y: -0.18, rx: 0.140, rz: 0.140 },
            ],
            shStart,
            shEnd,
            0.032,
            10,
          ),
        );
        c.add(
          'silver',
          new THREE.CylinderGeometry(0.082, 0.082, 0.19, 12),
          [0, -0.64, 0],
          [0, 0, Math.PI * 0.5],
        );

        c.buildInto(shoulder, this.materials, SHADOW_SLOTS, this.geometries);
      }

      // --- 2. 前臂与格斗护腕 (`forearmStyle` — 严禁探出拳锋 BVH 包络面！) ---
      {
        const c = new PartCollector(limbBake);
        // 前臂仿生肌束内核
        c.add(
          'frame',
          createBionicLoft(
            [
              { y: -0.58, rx: 0.082, rz: 0.086 },
              { y: -0.38, rx: 0.112, rz: 0.120 },
              { y: -0.16, rx: 0.128, rz: 0.138, backScale: 1.16 },
              { y: 0.0, rx: 0.095, rz: 0.105 },
            ],
            14,
          ),
        );

        switch (forearmStyle) {
          case 'gauntlet': {
            // Valkyrie sleek forearm shell
            c.add(
              'primary',
              createBionicLoft(
                [
                  { y: -0.54, rx: 0.108, rz: 0.114, oz: -0.01 },
                  { y: -0.32, rx: 0.148, rz: 0.156, frontScale: 1.05, backScale: 1.18 },
                  { y: -0.10, rx: 0.154, rz: 0.162, backScale: 1.24 },
                  { y: 0.04, rx: 0.105, rz: 0.125, oz: -0.04 },
                ],
                16,
              ),
            );
            c.add(
              'accent',
              createSweptHorn(
                [
                  [sideX * 0.135, -0.04, -0.06],
                  [sideX * 0.158, -0.26, -0.04],
                  [sideX * 0.122, -0.50, -0.01],
                ],
                [0.022, 0.028, 0.018],
                10,
                6,
              ),
            );
            c.add(
              'fistGlowMat',
              createSweptHorn(
                [
                  [sideX * 0.115, -0.12, 0.065],
                  [sideX * 0.132, -0.32, 0.075],
                  [sideX * 0.098, -0.53, 0.062],
                ],
                [0.016, 0.020, 0.018],
                10,
                6,
              ),
            );
            c.add(
              'fistGlowMat',
              createSweptHorn(
                [
                  [sideX * 0.055, -0.18, -0.155],
                  [sideX * 0.062, -0.36, -0.148],
                  [sideX * 0.048, -0.53, -0.105],
                ],
                [0.013, 0.016, 0.015],
                10,
                6,
              ),
            );

            // v5.5 Twin protruding crescent plasma knuckle-gauntlets (extending 0.58m past knuckles to y=-1.36m)
            const gc = new PartCollector([1, 1, 1]);
            // Matte outer steel C-ram curved knuckle carapace + forked forward ram tip
            const crescentXY: [number, number][] = sideX > 0
              ? [
                [0.10, -0.34],
                [0.24, -0.46],
                [0.32, -0.78],
                [0.28, -1.14],
                [0.08, -1.36],
                [0.12, -1.14],
                [0.17, -0.84],
                [0.12, -0.58],
                [0.04, -0.40],
              ]
              : [
                [-0.10, -0.34],
                [-0.04, -0.40],
                [-0.12, -0.58],
                [-0.17, -0.84],
                [-0.12, -1.14],
                [-0.08, -1.36],
                [-0.28, -1.14],
                [-0.32, -0.78],
                [-0.24, -0.46],
              ];
            gc.add('accent', createAirfoilBlade(crescentXY, 0.14, 0.018), [0, 0, 0.04]);
            // Secondary dorsal fin prong angled lower/outboard so gauntlet never forms an ear tangent near the helmet
            const upperProng: [number, number][] = sideX > 0
              ? [[0.14, -0.38], [0.34, -0.44], [0.36, -0.68], [0.22, -0.62]]
              : [[-0.14, -0.38], [-0.22, -0.62], [-0.36, -0.68], [-0.34, -0.44]];
            gc.add('primary', createAirfoilBlade(upperProng, 0.08, 0.012), [0, 0, -0.02]);
            // Narrow #b44cff inner plasma edge trim along concave ram inner face
            gc.add(
              'coreEmissive',
              createSweptHorn(
                [
                  [sideX * 0.145, -0.56, 0.06],
                  [sideX * 0.185, -0.88, 0.06],
                  [sideX * 0.125, -1.18, 0.055],
                  [sideX * 0.082, -1.35, 0.045],
                ],
                [0.011, 0.013, 0.011, 0.006],
                10,
                6,
              ),
            );
            // Secondary reactive surge strip synced to fistGlowMat
            gc.add(
              'fistGlowMat',
              createSweptHorn(
                [
                  [sideX * 0.16, -0.70, 0.105],
                  [sideX * 0.19, -0.96, 0.105],
                  [sideX * 0.10, -1.28, 0.085],
                ],
                [0.010, 0.013, 0.008],
                8,
                6,
              ),
            );
            gc.buildInto(forearm, this.materials, SHADOW_SLOTS, this.geometries, true);
            break;
          }

          case 'bracer_blade': {
            // v5.5 Ronin (SPLIT from gauntlet!): compact matte-obsidian samurai bracer + gold crest ridge
            c.add(
              'primary',
              createBionicLoft(
                [
                  { y: -0.54, rx: 0.106, rz: 0.112, oz: -0.01 },
                  { y: -0.30, rx: 0.142, rz: 0.148, frontScale: 1.04, backScale: 1.16 },
                  { y: -0.10, rx: 0.148, rz: 0.156, backScale: 1.22 },
                  { y: 0.04, rx: 0.102, rz: 0.120, oz: -0.04 },
                ],
                16,
              ),
            );
            // Brushed gold kote forearm splint bands
            c.add(
              'accent',
              createSweptHorn(
                [
                  [sideX * 0.132, -0.04, -0.05],
                  [sideX * 0.150, -0.26, -0.04],
                  [sideX * 0.118, -0.50, -0.01],
                ],
                [0.020, 0.024, 0.016],
                10,
                6,
              ),
            );
            c.add('accent', createRoundedStrip(0.08, 0.032, 0.16, 0.008), [sideX * 0.115, -0.20, 0.0]);
            c.add('accent', createRoundedStrip(0.08, 0.032, 0.14, 0.008), [sideX * 0.108, -0.42, 0.0]);
            c.add(
              'fistGlowMat',
              createSweptHorn(
                [
                  [sideX * 0.108, -0.16, 0.068],
                  [sideX * 0.122, -0.34, 0.072],
                  [sideX * 0.095, -0.50, 0.058],
                ],
                [0.012, 0.015, 0.012],
                8,
                6,
              ),
            );

            // R-forearm ONLY: externalized 2.55m single-edge curved katana/tachiblade inside movable bladeGroup
            if (side === 'right') {
              const bg = new THREE.Group();
              bg.name = 'RoninKatana';
              bg.position.set(-0.04, -0.56, 0.06);
              bg.rotation.set(this.curBladeDrawX, 0, 0);
              const kc = new PartCollector([1, 1, 1]);
              // Tsuka wrapped hilt (y = +0.16 .. -0.26)
              kc.add('frame', createLathePart([[0.032, -0.26], [0.035, 0.14]], 10));
              kc.add('accent', createLathePart([[0.040, 0.12], [0.040, 0.165]], 12)); // kashira pommel
              for (let r = 0; r < 4; r++) {
                kc.add('primary', new THREE.TorusGeometry(0.036, 0.009, 6, 12), [0, -0.20 + r * 0.085, 0], [Math.PI * 0.5, 0, 0]);
              }
              // Brushed gold tsuba handguard disc (Ø 0.26m) + habaki blade collar
              kc.add('accent', new THREE.CylinderGeometry(0.130, 0.130, 0.028, 20), [0, -0.26, 0.0]);
              kc.add('accent', createRoundedStrip(0.054, 0.10, 0.12, 0.010), [0, -0.31, 0.0]);
              // 2.13m curved single-edge tachiblade (subtle ~6° sori curve; matte steel spine + narrow #ff981a ha edge)
              // Built along +Y with edgeSign=+1 then flipped rot.x=PI -> runs down -Y with convex cutting edge facing -Z!
              kc.add(
                'silver',
                createCurvedBladeGeo(2.13, 0.132, 0.072, 0.22, 0.036, 20, 1),
                [0, -0.26, 0.0],
                [Math.PI, 0, 0],
              );
              // Dark matte gunmetal mune spine reinforcement strip
              kc.add(
                'primary',
                createCurvedBladeGeo(1.96, 0.056, 0.030, 0.20, 0.044, 16, 1),
                [0, -0.26, 0.038],
                [Math.PI, 0, 0],
              );
              // Narrow #ff981a glowing ha cutting-edge strip glued flush along convex edge
              kc.add(
                'coreEmissive',
                createEdgeFilamentGeo(2.13, 0.132, 0.072, 0.22, 0.016, 0.009, 20, 1),
                [0, -0.26, 0.0],
                [Math.PI, 0, 0],
              );
              kc.buildInto(bg, this.materials, SHADOW_SLOTS, this.geometries, true);
              tagVisualWeaponTree(bg);
              forearm.add(bg);
              this.bladeGroup = bg;
            }
            break;
          }

          case 'pile_bunker': {
            // 赤铸泰坦基础重装甲前臂（内部保持紧凑，外挂巨型武器统一 tag isVisualWeapon = true！）
            c.add(
              'primary',
              createBionicLoft(
                [
                  { y: -0.54, rx: 0.132, rz: 0.138, oz: -0.01 },
                  { y: -0.30, rx: 0.176, rz: 0.184, frontScale: 1.06, backScale: 1.22 },
                  { y: -0.08, rx: 0.182, rz: 0.188, backScale: 1.26 },
                  { y: 0.05, rx: 0.128, rz: 0.145, oz: -0.04 },
                ],
                16,
              ),
            );
            c.add(
              'fistGlowMat',
              createRoundedStrip(0.026, 0.34, 0.028, 0.008),
              [sideX * 0.162, -0.28, 0.095],
            );

            if (side === 'right') {
              // v5.5 R-arm GIANT Pile Bunker lance (~2.75m total: y=+0.58 breech down to y=-2.17 conical spike!)
              const pb = new THREE.Group();
              pb.name = 'TitanPileBunker';
              const pc = new PartCollector([1, 1, 1]);
              // Heavy boxy recoil breech housing & ammo drum (y = +0.58 .. -1.22)
              pc.add('primary', createRoundedStrip(0.46, 1.72, 0.48, 0.036), [-0.14, -0.30, 0.08]);
              pc.add('accent', createRoundedStrip(0.54, 0.34, 0.56, 0.030), [-0.14, 0.42, 0.08]); // rear recoil cap
              pc.add('accent', createRoundedStrip(0.52, 0.24, 0.54, 0.026), [-0.14, -1.10, 0.08]); // muzzle collar block
              // Side pressure drums & industrial cooling slats
              pc.add('accent', new THREE.CylinderGeometry(0.16, 0.16, 0.44, 14), [-0.42, 0.22, -0.06], [0, 0, Math.PI * 0.5]);
              pc.add('silver', new THREE.CylinderGeometry(0.08, 0.08, 0.52, 12), [-0.42, -0.36, 0.02]);
              for (let s = 0; s < 4; s++) {
                pc.add('frame', createRoundedStrip(0.50, 0.06, 0.14, 0.008), [-0.14, 0.06 - s * 0.24, 0.31]);
              }
              // Twin chrome hydraulic actuator rods flanking breech
              for (const rxOff of [-0.34, 0.06]) {
                pc.add('silver', new THREE.CylinderGeometry(0.048, 0.048, 1.62, 12), [rxOff, -0.38, 0.08]);
              }
              // Muzzle crown + thin glowing heat-ring collar (#ff3b30)
              pc.add('accent', createLathePart([[0.18, -1.26], [0.23, -1.22], [0.23, -1.14], [0.16, -1.14]], 16), [-0.14, 0, 0.08]);
              pc.add('coreEmissive', new THREE.TorusGeometry(0.178, 0.018, 6, 18), [-0.14, -1.21, 0.08], [Math.PI * 0.5, 0, 0]);
              pc.buildInto(pb, this.materials, SHADOW_SLOTS, this.geometries, true);

              // Movable 0.95m conical forged-steel spike inside bunkerSpikeGroup (shoots +0.65m/+0.72m!)
              const sg = new THREE.Group();
              sg.name = 'PileBunkerSpike';
              const sc = new PartCollector([1, 1, 1]);
              // Internal hydraulic tail shaft (keeps spike seated in muzzle when extended!)
              sc.add('silver', new THREE.CylinderGeometry(0.095, 0.105, 0.92, 14), [-0.14, -0.78, 0.08]);
              // Forged steel conical spike: y=-1.22 down to y=-2.17 (0.95m exact protrusion!)
              sc.add(
                'silver',
                createLathePart(
                  [
                    [0.008, -2.17],
                    [0.068, -1.78],
                    [0.132, -1.38],
                    [0.155, -1.22],
                  ],
                  16,
                ),
                [-0.14, 0, 0.08],
              );
              // Forged dark-steel fluting collars + narrow heat seam ring
              sc.add('accent', new THREE.TorusGeometry(0.142, 0.018, 6, 16), [-0.14, -1.28, 0.08], [Math.PI * 0.5, 0, 0]);
              sc.add('fistGlowMat', new THREE.TorusGeometry(0.118, 0.012, 6, 16), [-0.14, -1.48, 0.08], [Math.PI * 0.5, 0, 0]);
              sc.buildInto(sg, this.materials, SHADOW_SLOTS, this.geometries, true);
              tagVisualWeaponTree(sg);
              pb.add(sg);
              this.bunkerSpikeGroup = sg;

              tagVisualWeaponTree(pb);
              forearm.add(pb);
            } else {
              // v5.5 L-arm: Massive curved blast shield-ram (~1.55m W × 1.90m H) + 3 articulated hydraulic pincer fingers (+0.65m)
              const lShield = new THREE.Group();
              lShield.name = 'TitanShieldRam';
              const lc = new PartCollector([1, 1, 1]);
              // Massive curved bulldozer blast slab mounted outboard (+X) spanning y=+0.42..-1.48 (1.90m H) & ~1.55m W
              lc.add(
                'primary',
                createThickArcShell(
                  [
                    { y: -1.48, rx: 0.72, rz: 0.88 },
                    { y: -0.58, rx: 0.80, rz: 0.96 },
                    { y: 0.24, rx: 0.76, rz: 0.92 },
                    { y: 0.42, rx: 0.64, rz: 0.80 },
                  ],
                  -Math.PI * 0.36,
                  Math.PI * 0.36,
                  0.14,
                  14,
                ),
                [-0.22, 0, 0.04],
              );
              // Heavy steel bulldozer outer reinforcement ribs & sloped bumper brow
              for (const ry of [-1.24, -0.56, 0.14]) {
                lc.add(
                  'accent',
                  createThickArcShell(
                    [
                      { y: ry - 0.11, rx: 0.86, rz: 1.02 },
                      { y: ry + 0.11, rx: 0.86, rz: 1.02 },
                    ],
                    -Math.PI * 0.35,
                    Math.PI * 0.35,
                    0.09,
                    12,
                  ),
                  [-0.22, 0, 0.04],
                );
              }
              // Lower cowcatcher crusher teeth along y = -1.48 edge
              for (let ti = -2; ti <= 2; ti++) {
                const ang = ti * 0.30;
                lc.add(
                  'silver',
                  createAirfoilBlade([[0, 0], [-0.14, -0.26], [0.12, -0.26], [0.14, 0]], 0.085, 0.012),
                  [-0.22 + Math.cos(ang) * 0.72, -1.44, 0.04 + Math.sin(ang) * 0.88],
                  [0, -ang + Math.PI * 0.5, 0],
                );
              }
              // Recessed crimson slit on outer ram face + mounting girder to arm
              lc.add('coreEmissive', createRoundedStrip(0.036, 0.42, 0.06, 0.010), [0.64, -0.56, 0.04]);
              lc.add('frame', createRoundedStrip(0.46, 0.84, 0.44, 0.025), [0.30, -0.44, 0.0]);
              lc.buildInto(lShield, this.materials, SHADOW_SLOTS, this.geometries, true);
              tagVisualWeaponTree(lShield);
              forearm.add(lShield);

              // 3 articulated hydraulic siege pincer fingers protruding 0.65m past left fist (y=-0.84 .. -1.49m)
              this.clawFingerGroups = [];
              const clawDefs: ReadonlyArray<{ readonly pos: [number, number, number]; readonly rotY: number }> = [
                { pos: [0.12, -0.82, 0.14], rotY: 0.12 },
                { pos: [0.12, -0.82, -0.14], rotY: -0.12 },
                { pos: [-0.14, -0.82, 0.0], rotY: Math.PI },
              ];
              for (let fi = 0; fi < clawDefs.length; fi++) {
                const fg = new THREE.Group();
                fg.position.set(clawDefs[fi].pos[0], clawDefs[fi].pos[1], clawDefs[fi].pos[2]);
                fg.rotation.y = clawDefs[fi].rotY;
                const fc = new PartCollector([1, 1, 1]);
                const fingerPts: [number, number][] = [
                  [-0.04, 0.04],
                  [0.06, 0.02],
                  [0.14, -0.32],
                  [0.02, -0.65],
                  [-0.04, -0.40],
                ];
                fc.add('accent', createAirfoilBlade(fingerPts, 0.072, 0.012));
                fc.add('silver', new THREE.CylinderGeometry(0.036, 0.036, 0.12, 10), [0.02, 0.0, 0.0], [Math.PI * 0.5, 0, 0]);
                fc.buildInto(fg, this.materials, SHADOW_SLOTS, this.geometries, true);
                tagVisualWeaponTree(fg);
                forearm.add(fg);
                this.clawFingerGroups.push(fg);
              }
            }
            break;
          }

          case 'twin_edge': {
            // 苍刃幻影纤细护臂基础壳
            c.add(
              'primary',
              createBionicLoft(
                [
                  { y: -0.54, rx: 0.098, rz: 0.104, oz: -0.01 },
                  { y: -0.30, rx: 0.132, rz: 0.140, frontScale: 1.04, backScale: 1.18 },
                  { y: -0.08, rx: 0.138, rz: 0.146, backScale: 1.24 },
                  { y: 0.05, rx: 0.092, rz: 0.115, oz: -0.04 },
                ],
                16,
              ),
            );
            c.add(
              'fistGlowMat',
              createSweptHorn(
                [
                  [sideX * 0.102, -0.14, 0.065],
                  [sideX * 0.118, -0.32, 0.072],
                  [sideX * 0.092, -0.50, 0.058],
                ],
                [0.012, 0.015, 0.013],
                10,
                6,
              ),
            );

            // v5.5 BOTH forearms: LONG 2.15m reverse-grip curved falchion energy blades sweeping rearward & outboard + 0.42m forward parrying hook!
            const tb = new THREE.Group();
            tb.name = `PhantomTwinBlade_${side === 'left' ? 'L' : 'R'}`;
            tb.position.set(sideX * 0.14, -0.50, -0.04);
            // Subtle outboard yaw cant so curved blade faces read cleanly as scimitars (not razor edges) at 0° front silhouette
            tb.rotation.y = sideX * 0.52;
            const tc = new PartCollector([1, 1, 1]);
            // Blade grip clamp collar locked along outer forearm
            tc.add('accent', createRoundedStrip(0.082, 0.24, 0.14, 0.014), [0, 0.02, 0.0]);
            // 2.15m reverse-grip curved falchion sweeping rearward (+Y past elbow & -Z curve) & outboard (sideX)
            tc.add(
              'primary',
              createCurvedBladeGeo(2.15, 0.175, 0.072, 0.42, 0.044, 20, 1),
              [sideX * 0.02, -0.04, 0.0],
              [-0.24, 0, sideX * -0.16],
            );
            // Matte obsidian reinforcement spine ridge along concave rear curve
            tc.add(
              'accent',
              createCurvedBladeGeo(1.75, 0.068, 0.032, 0.30, 0.048, 14, 1),
              [sideX * 0.02, -0.04, -0.04],
              [-0.24, 0, sideX * -0.16],
            );
            // Razor-thin #00e5ff cutting edge filament along convex forward edge
            tc.add(
              'coreEmissive',
              createEdgeFilamentGeo(2.15, 0.175, 0.072, 0.42, 0.015, 0.008, 20, 1),
              [sideX * 0.02, -0.04, 0.0],
              [-0.24, 0, sideX * -0.16],
            );
            // Short 0.42m forward parrying hook extending past wrist (y = -0.04 .. -0.46 relative to tb = -0.54 .. -0.96 forearm!)
            const hookPts: [number, number][] = sideX > 0
              ? [[-0.02, -0.02], [0.06, -0.04], [0.14, -0.26], [0.08, -0.42], [0.0, -0.28]]
              : [[0.02, -0.02], [0.0, -0.28], [-0.08, -0.42], [-0.14, -0.26], [-0.06, -0.04]];
            tc.add('accent', createAirfoilBlade(hookPts, 0.026, 0.007), [0, -0.04, 0.06], [0.18, 0, 0]);
            tc.add(
              'coreEmissive',
              createSweptHorn(
                [[sideX * 0.04, -0.06, 0.08], [sideX * 0.13, -0.28, 0.09], [sideX * 0.08, -0.44, 0.11]],
                [0.007, 0.009, 0.004],
                8,
                6,
              ),
            );
            tc.buildInto(tb, this.materials, SHADOW_SLOTS, this.geometries, true);
            tagVisualWeaponTree(tb);
            forearm.add(tb);
            break;
          }
        }

        c.buildInto(forearm, this.materials, SHADOW_SLOTS, this.geometries);
      }

      // --- 3. 重装指节格斗铁拳 (`fistGlowMat` 蓄能护指，严格保持紧凑干净拳锋 BVH) ---
      {
        const c = new PartCollector(limbBake);
        // 腕部球形强力关节
        c.add('silver', createSculptedSphere(0.078, 0.070, 0.078, 12, 10), [0, 0, 0]);
        // 饱满重装拳背与拳掌核（pile_bunker 略宽厚但严格不超 y=-0.20 撞击面）
        const fistRadMul = forearmStyle === 'pile_bunker' ? 1.12 : forearmStyle === 'twin_edge' ? 0.94 : 1.0;
        c.add(
          'primary',
          createBionicLoft(
            [
              { y: -0.20, rx: 0.092 * fistRadMul, rz: 0.108 * fistRadMul, oz: 0.01 },
              { y: -0.13, rx: 0.118 * fistRadMul, rz: 0.132 * fistRadMul, oz: 0.015, frontScale: 1.15 },
              { y: -0.05, rx: 0.112 * fistRadMul, rz: 0.120 * fistRadMul, oz: 0.01 },
              { y: 0.01, rx: 0.088 * fistRadMul, rz: 0.095 * fistRadMul },
            ],
            14,
          ),
        );
        // 蜷曲攥紧的四指装甲指节
        for (let f = 0; f < 4; f++) {
          const zOff = -0.055 + f * 0.038;
          c.add(
            'frame',
            createSculptedSphere(0.052, 0.052, 0.022, 10, 8),
            [sideX * -0.035, -0.155, zOff + 0.03],
          );
        }
        // 横扣在拳面外侧的强壮拇指
        c.add(
          'primary',
          createBionicLoft(
            [
              { y: -0.15, rx: 0.038, rz: 0.042 },
              { y: -0.07, rx: 0.044, rz: 0.048 },
            ],
            10,
          ),
          [sideX * -0.075, -0.02, 0.075],
          [0.45, 0, sideX * 0.42],
        );

        // 重装指节铁拳护手 + 拳锋能量护指（`fistGlowMat`）
        c.add(
          'fistGlowMat',
          createRoundedStrip(0.165 * fistRadMul, 0.078, 0.068, 0.024),
          [sideX * 0.022, -0.155, 0.088],
          [0.14, sideX * 0.12, 0],
        );
        for (let k = 0; k < 4; k++) {
          const kx = sideX * (-0.042 + k * 0.032);
          c.add(
            'fistGlowMat',
            createSculptedSphere(0.024, 0.028, 0.026, 8, 8),
            [kx, -0.185, 0.072],
          );
        }
        c.add(
          'fistGlowMat',
          createRoundedStrip(0.062, 0.105, 0.026, 0.012),
          [sideX * 0.095 * fistRadMul, -0.095, 0.015],
          [0, Math.PI * 0.5, 0],
        );
        // 腕环（由 trimRouting.jointRingSlot 驱动）
        c.add(
          trim.jointRingSlot,
          new THREE.TorusGeometry(0.098 * fistRadMul, 0.014, 8, 16),
          [0, -0.02, 0],
          [Math.PI * 0.5, 0, 0],
        );

        c.buildInto(fist, this.materials, SHADOW_SLOTS, this.geometries);
      }
    };

    buildBionicArm('right', rightShoulder, rightForearm, rightFist);
    buildBionicArm('left', leftShoulder, leftForearm, leftFist);

    // =========================================================================
    // (E) 修长流线仿生格斗双腿 & 战靴 (Hips / Knees / Ankles)
    // =========================================================================
    const buildBionicLeg = (
      side: 'left' | 'right',
      hip: THREE.Group,
      knee: THREE.Group,
      ankle: THREE.Group,
    ) => {
      const sideX = side === 'left' ? 1 : -1;
      const isHeavyLeg = asm.shoulderStyle === 'heavy_bulk' || asm.chestStyle === 'fortress_plate';
      const legRadMul = isHeavyLeg ? 1.17 : 1.0;

      // --- 1. 健美流线大腿 (heavy_bulk 额外加厚 +17% 支撑重型堡垒上身！) ---
      {
        const c = new PartCollector(limbBake);
        c.add(
          'frame',
          createBionicLoft(
            [
              { y: -0.90, rx: 0.115 * legRadMul, rz: 0.125 * legRadMul },
              { y: -0.64, rx: 0.155 * legRadMul, rz: 0.175 * legRadMul, frontScale: 1.12, backScale: 1.06 },
              { y: -0.32, rx: 0.185 * legRadMul, rz: 0.205 * legRadMul, frontScale: 1.15, backScale: 1.10 },
              { y: -0.06, rx: 0.165 * legRadMul, rz: 0.175 * legRadMul },
            ],
            16,
          ),
        );
        const thStart = sideX > 0 ? -Math.PI * 0.25 : Math.PI * 0.42;
        const thEnd = sideX > 0 ? Math.PI * 0.58 : Math.PI * 1.25;
        c.add(
          'primary',
          createThickArcShell(
            [
              { y: -0.82, rx: 0.135 * legRadMul, rz: 0.145 * legRadMul, frontScale: 1.15 },
              { y: -0.52, rx: 0.188 * legRadMul, rz: 0.205 * legRadMul, frontScale: 1.18 },
              { y: -0.22, rx: 0.208 * legRadMul, rz: 0.222 * legRadMul, frontScale: 1.15 },
              { y: -0.06, rx: 0.175 * legRadMul, rz: 0.185 * legRadMul },
            ],
            thStart,
            thEnd,
            0.044 * (isHeavyLeg ? 1.18 : 1.0),
            12,
          ),
        );
        const tbStart = sideX > 0 ? Math.PI * 1.25 : Math.PI * 1.18;
        const tbEnd = sideX > 0 ? Math.PI * 1.82 : Math.PI * 1.75;
        c.add(
          'primary',
          createThickArcShell(
            [
              { y: -0.76, rx: 0.130 * legRadMul, rz: 0.140 * legRadMul, backScale: 1.14 },
              { y: -0.44, rx: 0.175 * legRadMul, rz: 0.195 * legRadMul, backScale: 1.16 },
              { y: -0.18, rx: 0.185 * legRadMul, rz: 0.200 * legRadMul, backScale: 1.12 },
            ],
            tbStart,
            tbEnd,
            0.036 * (isHeavyLeg ? 1.18 : 1.0),
            10,
          ),
        );
        c.add(
          trim.trimLineSlot,
          createSweptHorn(
            [
              [sideX * 0.205 * legRadMul, -0.16, 0.04],
              [sideX * 0.202 * legRadMul, -0.46, 0.06],
              [sideX * 0.148 * legRadMul, -0.78, 0.04],
            ],
            [0.012, 0.015, 0.010],
            10,
            6,
          ),
        );
        c.add(
          'silver',
          new THREE.CylinderGeometry(0.095 * legRadMul, 0.095 * legRadMul, 0.22 * legRadMul, 14),
          [0, -0.90, 0],
          [0, 0, Math.PI * 0.5],
        );

        c.buildInto(hip, this.materials, SHADOW_SLOTS, this.geometries);
      }

      // --- 2. 凌厉流线小腿 & 雕塑护膝 ---
      {
        const c = new PartCollector(limbBake);
        c.add(
          'frame',
          createBionicLoft(
            [
              { y: -0.84, rx: 0.082 * legRadMul, rz: 0.090 * legRadMul },
              { y: -0.62, rx: 0.105 * legRadMul, rz: 0.125 * legRadMul, backScale: 1.15 },
              { y: -0.34, rx: 0.135 * legRadMul, rz: 0.162 * legRadMul, frontScale: 1.05, backScale: 1.28 },
              { y: -0.12, rx: 0.125 * legRadMul, rz: 0.142 * legRadMul, backScale: 1.12 },
              { y: 0.0, rx: 0.105 * legRadMul, rz: 0.115 * legRadMul },
            ],
            16,
          ),
        );
        c.add(
          'primary',
          createThickArcShell(
            [
              { y: -0.14, rx: 0.132 * legRadMul, rz: 0.155 * legRadMul, frontScale: 1.24 },
              { y: 0.02, rx: 0.138 * legRadMul, rz: 0.165 * legRadMul, frontScale: 1.32 },
              { y: 0.14, rx: 0.095 * legRadMul, rz: 0.135 * legRadMul, frontScale: 1.26 },
            ],
            Math.PI * 0.22,
            Math.PI * 0.78,
            0.044 * (isHeavyLeg ? 1.18 : 1.0),
            10,
          ),
        );
        c.add(
          trim.trimLineSlot,
          createRoundedStrip(0.024, 0.14, 0.032, 0.008),
          [0, 0.03, 0.228 * legRadMul],
          [-0.14, 0, 0],
        );
        c.add(
          'primary',
          createThickArcShell(
            [
              { y: -0.78, rx: 0.095 * legRadMul, rz: 0.108 * legRadMul, frontScale: 1.16 },
              { y: -0.48, rx: 0.135 * legRadMul, rz: 0.155 * legRadMul, frontScale: 1.22 },
              { y: -0.16, rx: 0.145 * legRadMul, rz: 0.162 * legRadMul, frontScale: 1.20 },
            ],
            Math.PI * 0.16,
            Math.PI * 0.84,
            0.042 * (isHeavyLeg ? 1.18 : 1.0),
            12,
          ),
        );
        c.add(
          'primary',
          createThickArcShell(
            [
              { y: -0.72, rx: 0.098 * legRadMul, rz: 0.112 * legRadMul, backScale: 1.22 },
              { y: -0.34, rx: 0.152 * legRadMul, rz: 0.178 * legRadMul, backScale: 1.34 },
              { y: -0.12, rx: 0.135 * legRadMul, rz: 0.152 * legRadMul, backScale: 1.18 },
            ],
            Math.PI * 1.16,
            Math.PI * 1.84,
            0.040 * (isHeavyLeg ? 1.18 : 1.0),
            12,
          ),
        );
        c.add('silver', createSculptedSphere(0.082 * legRadMul, 0.078 * legRadMul, 0.088 * legRadMul, 12, 10), [0, -0.84, 0]);

        c.buildInto(knee, this.materials, SHADOW_SLOTS, this.geometries);
      }

      // --- 3. 流线仿生格斗战靴 + 脚跟极细微喷口 (heavy_bulk 加宽平底履带战靴！) ---
      {
        const isHeavyFoot = asm.shoulderStyle === 'heavy_bulk' || asm.chestStyle === 'fortress_plate';
        const c = new PartCollector(limbBake);
        if (isHeavyFoot) {
          c.add(
            'primary',
            createBionicLoft(
              [
                { y: -0.15, rx: 0.175, rz: 0.285, oz: 0.06, frontScale: 1.16, backScale: 1.05 },
                { y: -0.075, rx: 0.182, rz: 0.295, oz: 0.055, frontScale: 1.18, backScale: 1.06 },
                { y: 0.0, rx: 0.135, rz: 0.195, oz: 0.02 },
                { y: 0.06, rx: 0.108, rz: 0.130, oz: 0.0 },
              ],
              14,
            ),
          );
          c.add(
            'frame',
            createBionicLoft(
              [
                { y: -0.155, rx: 0.190, rz: 0.305, oz: 0.065, frontScale: 1.18, backScale: 1.08 },
                { y: -0.105, rx: 0.195, rz: 0.308, oz: 0.065, frontScale: 1.18, backScale: 1.08 },
              ],
              14,
            ),
          );
          // Flat industrial tread-boot heel stabilizer lugs & toe bumper
          c.add('accent', createRoundedStrip(0.32, 0.095, 0.16, 0.018), [0, -0.09, 0.26]);
          c.add('accent', createRoundedStrip(0.30, 0.085, 0.14, 0.016), [0, -0.095, -0.19]);
        } else {
          c.add(
            'primary',
            createBionicLoft(
              [
                { y: -0.15, rx: 0.115, rz: 0.225, oz: 0.07, frontScale: 1.12, backScale: 0.92 },
                { y: -0.09, rx: 0.122, rz: 0.235, oz: 0.065, frontScale: 1.16, backScale: 0.96 },
                { y: -0.02, rx: 0.105, rz: 0.165, oz: 0.02 },
                { y: 0.04, rx: 0.088, rz: 0.105, oz: 0.0 },
              ],
              14,
            ),
          );
          c.add(
            'frame',
            createBionicLoft(
              [
                { y: -0.155, rx: 0.118, rz: 0.24, oz: 0.075, frontScale: 1.15, backScale: 0.95 },
                { y: -0.115, rx: 0.124, rz: 0.245, oz: 0.075, frontScale: 1.15, backScale: 0.95 },
              ],
              14,
            ),
          );
        }
        c.add(
          trim.jointRingSlot,
          new THREE.CylinderGeometry(0.052, 0.052, isHeavyFoot ? 0.26 : 0.20, 12),
          [0, -0.02, 0],
          [0, 0, Math.PI * 0.5],
        );
        c.add('silver', createSculptedSphere(0.048, 0.042, 0.062, 10, 8), [0, -0.06, -0.14]);
        this.attachMicroThruster(ankle, [0, -0.07, -0.18], [0.85, 0, 0], 0.036, 0.52, limbBake);

        c.buildInto(ankle, this.materials, SHADOW_SLOTS, this.geometries);
      }
    };

    buildBionicLeg('left', leftHip, leftKnee, leftAnkle);
    buildBionicLeg('right', rightHip, rightKnee, rightAnkle);

    // =========================================================================
    // (F) 精准挂点锚点（按 bodyScale 同步缩放，{1,1,1} 时与 v4.x 逐位一致！）
    // =========================================================================
    const rightHandSocket = new THREE.Object3D();
    rightHandSocket.position.set(0, -0.18 * sy, 0.10 * lr);
    rightFist.add(rightHandSocket);

    const leftHandSocket = new THREE.Object3D();
    leftHandSocket.position.set(0, -0.18 * sy, 0.10 * lr);
    leftFist.add(leftHandSocket);

    const bladeTipSocket = new THREE.Object3D();
    const bladeBaseSocket = new THREE.Object3D();
    if (this.bladeGroup) {
      // Align slash-ribbon sockets directly to the real 2.55m curved katana hilt & tip
      bladeBaseSocket.position.set(0, -0.36, 0.0);
      bladeTipSocket.position.set(0, -2.38, 0.20);
      this.bladeGroup.add(bladeBaseSocket, bladeTipSocket);
    } else {
      bladeTipSocket.position.set(0, -0.20 * sy, 0.11 * lr);
      rightFist.add(bladeTipSocket);
      bladeBaseSocket.position.set(0, -0.48 * sy, 0.04 * lr);
      rightForearm.add(bladeBaseSocket);
    }

    const muzzleSocket = new THREE.Object3D();
    muzzleSocket.position.set(0, -0.18 * sy, 0.11 * lr);
    leftFist.add(muzzleSocket);

    const chestSocket = new THREE.Object3D();
    chestSocket.position.set(0, 0.72 * sy, 0.34 * sz);
    torso.add(chestSocket);

    const visorSocket = new THREE.Object3D();
    visorSocket.position.set(visorLocalPos[0] * hs, visorLocalPos[1] * hs, visorLocalPos[2] * hs);
    head.add(visorSocket);

    return {
      root: this.root,
      pelvis,
      torso,
      head,
      rightShoulder,
      rightForearm,
      rightFist,
      leftShoulder,
      leftForearm,
      leftFist,
      leftHip,
      leftKnee,
      leftAnkle,
      rightHip,
      rightKnee,
      rightAnkle,
      sockets: {
        rightHand: rightHandSocket,
        leftHand: leftHandSocket,
        muzzle: muzzleSocket,
        chest: chestSocket,
        bladeTip: bladeTipSocket,
        bladeBase: bladeBaseSocket,
      },
      visorSocket,
    };
  }

  // ===========================================================================
  // 4. 全套 24 动作原语 (Pose Primitives) + 行为元数据表 + 解剖学限位修饰器
  // ===========================================================================

  private static readonly DEFAULT_ACTION_TO_POSE: Readonly<Record<ActionState, PosePrimitiveId>> = {
    idle: 'idle_stance',
    move: 'locomotion_run',
    dash: 'dash_burst',
    melee1: 'combo_jab',
    melee2: 'combo_hook',
    melee3: 'combo_uppercut',
    dash_attack: 'low_lunge',
    ranged_light: 'shockwave_jab',
    charge_start: 'ult_charge',
    ranged_heavy: 'shockwave_straight',
    guard: 'guard',
    parry_counter: 'parry_counter',
    ult_startup: 'ult_charge',
    ult_active: 'ult_dash',
    ult_recovery: 'ult_dash',
    hitstun: 'hitstun',
    armor_break: 'armor_break',
    core_shatter: 'core_shatter',
    ko: 'ko_collapse',
    fist_clash: 'fist_clash',
    spin_kick: 'spin_kick',
    aerial_slam: 'aerial_slam',
    skid_knockback: 'skid_knockback',
  };

  /**
   * P1-3 行为元数据表：彻底替代 `updatePose` 中残余的 `state.action` 硬编码判断！
   * - `spinYaw`: 整周 360° 旋踢高刚度跟踪且退出时归约 [-π, π]
   * - `snappy`: 高爆发阻尼档 (30.0 vs 16.0)
   * - `leaping`: 跃击动作单向防穿台托底（不把空中摆动脚强行拉地）
   * - `burstJet`: 微喷口瞬时气焰窗（boolean 或归一化进度区间 [minP, maxP]）
   * - `defaultFistGlow`: 未显式传 `state.fistChargeGlow` 时的拳锋蓄能回退策略
   * - `useClashIk`: 启用双拳对撞二骨 IK
   * - `wholeBodyGround`: KO 态按整身 15 部件实零接地并走真实展示时钟
   */
  private static readonly POSE_PRIMITIVE_META: Readonly<
    Record<
      PosePrimitiveId,
      {
        readonly spinYaw: boolean;
        readonly snappy: boolean;
        readonly leaping: boolean;
        readonly burstJet: boolean | { readonly minP: number; readonly maxP: number };
        readonly defaultFistGlow: 'none' | 'charge' | number;
        readonly useClashIk: boolean;
        readonly wholeBodyGround: boolean;
      }
    >
  > = {
    idle_stance: { spinYaw: false, snappy: false, leaping: false, burstJet: false, defaultFistGlow: 'none', useClashIk: false, wholeBodyGround: false },
    locomotion_run: { spinYaw: false, snappy: false, leaping: false, burstJet: false, defaultFistGlow: 'none', useClashIk: false, wholeBodyGround: false },
    dash_burst: { spinYaw: false, snappy: false, leaping: false, burstJet: true, defaultFistGlow: 'none', useClashIk: false, wholeBodyGround: false },
    combo_jab: { spinYaw: false, snappy: true, leaping: false, burstJet: false, defaultFistGlow: 'none', useClashIk: false, wholeBodyGround: false },
    combo_hook: { spinYaw: false, snappy: true, leaping: false, burstJet: false, defaultFistGlow: 'none', useClashIk: false, wholeBodyGround: false },
    combo_uppercut: { spinYaw: false, snappy: true, leaping: true, burstJet: false, defaultFistGlow: 'none', useClashIk: false, wholeBodyGround: false },
    flying_knee: { spinYaw: false, snappy: true, leaping: true, burstJet: true, defaultFistGlow: 'none', useClashIk: false, wholeBodyGround: false },
    low_lunge: { spinYaw: false, snappy: true, leaping: true, burstJet: true, defaultFistGlow: 'none', useClashIk: false, wholeBodyGround: false },
    shoulder_ram: { spinYaw: false, snappy: true, leaping: false, burstJet: true, defaultFistGlow: 0.75, useClashIk: false, wholeBodyGround: false },
    spin_kick: { spinYaw: true, snappy: true, leaping: true, burstJet: { minP: 0.12, maxP: 0.80 }, defaultFistGlow: 'none', useClashIk: false, wholeBodyGround: false },
    aerial_slam: { spinYaw: false, snappy: true, leaping: true, burstJet: { minP: 0.0, maxP: 0.72 }, defaultFistGlow: 0.95, useClashIk: false, wholeBodyGround: false },
    phase_strike: { spinYaw: false, snappy: true, leaping: true, burstJet: true, defaultFistGlow: 0.92, useClashIk: false, wholeBodyGround: false },
    fist_clash: { spinYaw: false, snappy: true, leaping: false, burstJet: false, defaultFistGlow: 0.95, useClashIk: true, wholeBodyGround: false },
    guard: { spinYaw: false, snappy: false, leaping: false, burstJet: false, defaultFistGlow: 'none', useClashIk: false, wholeBodyGround: false },
    parry_counter: { spinYaw: false, snappy: true, leaping: false, burstJet: false, defaultFistGlow: 'none', useClashIk: false, wholeBodyGround: false },
    skid_knockback: { spinYaw: false, snappy: false, leaping: false, burstJet: false, defaultFistGlow: 'none', useClashIk: false, wholeBodyGround: false },
    ult_charge: { spinYaw: false, snappy: false, leaping: false, burstJet: false, defaultFistGlow: 'charge', useClashIk: false, wholeBodyGround: false },
    ult_dash: { spinYaw: false, snappy: true, leaping: false, burstJet: true, defaultFistGlow: 0.95, useClashIk: false, wholeBodyGround: false },
    shockwave_jab: { spinYaw: false, snappy: false, leaping: false, burstJet: false, defaultFistGlow: 'none', useClashIk: false, wholeBodyGround: false },
    shockwave_straight: { spinYaw: false, snappy: false, leaping: false, burstJet: false, defaultFistGlow: 'none', useClashIk: false, wholeBodyGround: false },
    hitstun: { spinYaw: false, snappy: false, leaping: false, burstJet: false, defaultFistGlow: 'none', useClashIk: false, wholeBodyGround: false },
    armor_break: { spinYaw: false, snappy: false, leaping: false, burstJet: false, defaultFistGlow: 'none', useClashIk: false, wholeBodyGround: false },
    core_shatter: { spinYaw: false, snappy: false, leaping: false, burstJet: false, defaultFistGlow: 'none', useClashIk: false, wholeBodyGround: false },
    ko_collapse: { spinYaw: false, snappy: false, leaping: false, burstJet: false, defaultFistGlow: 'none', useClashIk: false, wholeBodyGround: true },
    // v5.5 Ronin (8)
    iaido_hilt_check: { spinYaw: false, snappy: true, leaping: false, burstJet: false, defaultFistGlow: 0.45, useClashIk: false, wholeBodyGround: false },
    katana_slash_h: { spinYaw: false, snappy: true, leaping: false, burstJet: false, defaultFistGlow: 0.65, useClashIk: false, wholeBodyGround: false },
    katana_cleave_v: { spinYaw: false, snappy: true, leaping: true, burstJet: false, defaultFistGlow: 0.85, useClashIk: false, wholeBodyGround: false },
    iaido_guard: { spinYaw: false, snappy: false, leaping: false, burstJet: false, defaultFistGlow: 0.28, useClashIk: false, wholeBodyGround: false },
    iaido_counter: { spinYaw: false, snappy: true, leaping: false, burstJet: true, defaultFistGlow: 0.95, useClashIk: false, wholeBodyGround: false },
    katana_whirl_slash: { spinYaw: true, snappy: true, leaping: true, burstJet: { minP: 0.10, maxP: 0.84 }, defaultFistGlow: 0.82, useClashIk: false, wholeBodyGround: false },
    katana_meteor_cleave: { spinYaw: false, snappy: true, leaping: true, burstJet: { minP: 0.0, maxP: 0.72 }, defaultFistGlow: 0.95, useClashIk: false, wholeBodyGround: false },
    iaido_moon_ult: { spinYaw: false, snappy: true, leaping: false, burstJet: true, defaultFistGlow: 1.0, useClashIk: false, wholeBodyGround: false },
    // v5.5 Titan (7)
    piston_hammer: { spinYaw: false, snappy: true, leaping: false, burstJet: false, defaultFistGlow: 0.72, useClashIk: false, wholeBodyGround: false },
    heavy_sweep: { spinYaw: false, snappy: true, leaping: false, burstJet: false, defaultFistGlow: 0.65, useClashIk: false, wholeBodyGround: false },
    twin_smash: { spinYaw: false, snappy: true, leaping: false, burstJet: { minP: 0.20, maxP: 0.65 }, defaultFistGlow: 0.92, useClashIk: false, wholeBodyGround: false },
    fortress_brace: { spinYaw: false, snappy: false, leaping: false, burstJet: false, defaultFistGlow: 0.30, useClashIk: false, wholeBodyGround: false },
    bunker_counter: { spinYaw: false, snappy: true, leaping: false, burstJet: true, defaultFistGlow: 0.95, useClashIk: false, wholeBodyGround: false },
    bunker_quake_slam: { spinYaw: false, snappy: true, leaping: true, burstJet: { minP: 0.0, maxP: 0.74 }, defaultFistGlow: 0.98, useClashIk: false, wholeBodyGround: false },
    pile_cataclysm_ult: { spinYaw: false, snappy: true, leaping: false, burstJet: true, defaultFistGlow: 1.0, useClashIk: false, wholeBodyGround: false },
    // v5.5 Phantom (7)
    twin_cross_slash: { spinYaw: false, snappy: true, leaping: false, burstJet: false, defaultFistGlow: 0.68, useClashIk: false, wholeBodyGround: false },
    spin_blade_flurry: { spinYaw: false, snappy: true, leaping: false, burstJet: { minP: 0.10, maxP: 0.78 }, defaultFistGlow: 0.80, useClashIk: false, wholeBodyGround: false },
    mist_evade_guard: { spinYaw: false, snappy: true, leaping: false, burstJet: false, defaultFistGlow: 0.35, useClashIk: false, wholeBodyGround: false },
    mirage_counter: { spinYaw: false, snappy: true, leaping: false, burstJet: true, defaultFistGlow: 0.95, useClashIk: false, wholeBodyGround: false },
    twin_scissor_spin: { spinYaw: true, snappy: true, leaping: true, burstJet: { minP: 0.08, maxP: 0.85 }, defaultFistGlow: 0.88, useClashIk: false, wholeBodyGround: false },
    phase_dive_xcut: { spinYaw: false, snappy: true, leaping: true, burstJet: { minP: 0.0, maxP: 0.74 }, defaultFistGlow: 0.95, useClashIk: false, wholeBodyGround: false },
    zero_blitz_ult: { spinYaw: false, snappy: true, leaping: false, burstJet: true, defaultFistGlow: 1.0, useClashIk: false, wholeBodyGround: false },
  };

  private static readonly ULT_CHARGE_POSE_META: Readonly<
    Record<
      UltChargePoseId,
      {
        readonly spinYaw: boolean;
        readonly snappy: boolean;
        readonly leaping: boolean;
        readonly burstJet: boolean | { readonly minP: number; readonly maxP: number };
        readonly defaultFistGlow: 'none' | 'charge' | number;
        readonly useClashIk: boolean;
        readonly wholeBodyGround: boolean;
      }
    >
  > = {
    valk_ult_charge: { spinYaw: false, snappy: false, leaping: true, burstJet: true, defaultFistGlow: 'charge', useClashIk: false, wholeBodyGround: false },
    ronin_ult_charge: { spinYaw: false, snappy: false, leaping: false, burstJet: false, defaultFistGlow: 'charge', useClashIk: false, wholeBodyGround: false },
    titan_ult_charge: { spinYaw: false, snappy: false, leaping: false, burstJet: { minP: 0.45, maxP: 1.0 }, defaultFistGlow: 'charge', useClashIk: false, wholeBodyGround: false },
    phantom_ult_charge: { spinYaw: false, snappy: true, leaping: false, burstJet: { minP: 0.68, maxP: 1.0 }, defaultFistGlow: 'charge', useClashIk: false, wholeBodyGround: false },
  };

  private static getPoseMeta(poseId: InternalPoseId) {
    return (
      MechaRig.ULT_CHARGE_POSE_META[poseId as UltChargePoseId] ??
      MechaRig.POSE_PRIMITIVE_META[poseId as PosePrimitiveId] ??
      MechaRig.POSE_PRIMITIVE_META.ult_charge
    );
  }

  /** 按优先级解析当前帧应执行的动作原语 ID 与合成修饰器（支持分机体大招蓄力英雄姿势） */
  private resolvePoseSpec(state: MechaRenderState): {
    readonly poseId: InternalPoseId;
    readonly tempoScale: number;
    readonly amplitude: number;
    readonly snapScale: number;
    readonly pelvisYOffset: number;
    readonly mirror: boolean;
  } {
    const profile = this.def.animProfile;
    const override = profile.actionOverrides?.[state.action === 'ult_recovery' ? 'ult_active' : state.action];
    const rawPoseId: InternalPoseId =
      (state.poseId as InternalPoseId | undefined) ??
      override?.poseId ??
      MechaRig.DEFAULT_ACTION_TO_POSE[state.action];
    const poseId: InternalPoseId =
      rawPoseId === 'ult_charge' && state.action === 'ult_startup'
        ? resolveUltChargePoseId(this.def.id)
        : rawPoseId;

    const base = profile.baseModifier;
    const ov = override?.modifier;
    const st = state.poseModifier;

    const isUltChargePose =
      poseId === 'valk_ult_charge' ||
      poseId === 'ronin_ult_charge' ||
      poseId === 'titan_ult_charge' ||
      poseId === 'phantom_ult_charge';

    return {
      poseId,
      tempoScale: isUltChargePose || state.action === 'ult_active' || state.action === 'ult_recovery'
        ? 1.0
        : (st?.tempoScale ?? ov?.tempoScale ?? base.tempoScale ?? 1.0),
      amplitude: st?.amplitude ?? ov?.amplitude ?? base.amplitude ?? 1.0,
      snapScale: st?.snapScale ?? ov?.snapScale ?? base.snapScale ?? 1.0,
      pelvisYOffset: st?.pelvisYOffset ?? ov?.pelvisYOffset ?? base.pelvisYOffset ?? 0.0,
      mirror: st?.mirror ?? ov?.mirror ?? base.mirror ?? false,
    };
  }

  /**
   * P1-4 姿态修饰器合成 + 严格解剖学限位 + `pelvisY` 按 `bodyScale.height` 缩放：
   * - 单位参数且单位体型（valkyrie / ronin）直通恒等返回，杜绝浮点偏差；
   * - 非单位幅值/镜像/身高自动执行肘膝防反折限位（lElX/rElX <= -0.02, lKneeX/rKneeX >= 0.02）。
   */
  private applyPoseModifier(
    pose: PoseTarget,
    poseId: InternalPoseId,
    mod: {
      readonly amplitude: number;
      readonly pelvisYOffset: number;
      readonly mirror: boolean;
    },
  ): PoseTarget {
    const meta = MechaRig.getPoseMeta(poseId);
    const hScale = this.bodyScale.height;
    const isIdentity =
      Math.abs(mod.amplitude - 1.0) < 1e-6 &&
      Math.abs(mod.pelvisYOffset) < 1e-6 &&
      !mod.mirror &&
      Math.abs(hScale - 1.0) < 1e-6;
    if (isIdentity) {
      return pose;
    }

    // 1. 幅度缩放（以基础战姿为原点，保护 360° 旋踢整周旋转与 KO 倒地终态不被放大歪斜）
    const amp = meta.wholeBodyGround ? 1.0 : mod.amplitude;
    if (Math.abs(amp - 1.0) > 1e-6) {
      const base = createCombatStancePose();
      const scaleAngle = (cur: number, ref: number) => ref + (cur - ref) * amp;
      pose.pelvisPitch = scaleAngle(pose.pelvisPitch, base.pelvisPitch);
      if (!meta.spinYaw) {
        pose.pelvisYaw = scaleAngle(pose.pelvisYaw, base.pelvisYaw);
      }
      pose.pelvisRoll = scaleAngle(pose.pelvisRoll, base.pelvisRoll);
      pose.torsoPitch = scaleAngle(pose.torsoPitch, base.torsoPitch);
      pose.torsoYaw = scaleAngle(pose.torsoYaw, base.torsoYaw);
      pose.torsoRoll = scaleAngle(pose.torsoRoll, base.torsoRoll);
      pose.headPitch = scaleAngle(pose.headPitch, base.headPitch);
      pose.headRoll = scaleAngle(pose.headRoll, base.headRoll);

      pose.rShX = scaleAngle(pose.rShX, base.rShX);
      pose.rShY = scaleAngle(pose.rShY, base.rShY);
      pose.rShZ = scaleAngle(pose.rShZ, base.rShZ);
      pose.rElX = scaleAngle(pose.rElX, base.rElX);
      pose.rElY = scaleAngle(pose.rElY, base.rElY);
      pose.rFistX = scaleAngle(pose.rFistX, base.rFistX);

      pose.lShX = scaleAngle(pose.lShX, base.lShX);
      pose.lShY = scaleAngle(pose.lShY, base.lShY);
      pose.lShZ = scaleAngle(pose.lShZ, base.lShZ);
      pose.lElX = scaleAngle(pose.lElX, base.lElX);
      pose.lElY = scaleAngle(pose.lElY, base.lElY);
      pose.lFistX = scaleAngle(pose.lFistX, base.lFistX);

      pose.lLegX = scaleAngle(pose.lLegX, base.lLegX);
      pose.lLegZ = scaleAngle(pose.lLegZ, base.lLegZ);
      pose.lKneeX = scaleAngle(pose.lKneeX, base.lKneeX);
      pose.lAnkleX = scaleAngle(pose.lAnkleX, base.lAnkleX);

      pose.rLegX = scaleAngle(pose.rLegX, base.rLegX);
      pose.rLegZ = scaleAngle(pose.rLegZ, base.rLegZ);
      pose.rKneeX = scaleAngle(pose.rKneeX, base.rKneeX);
      pose.rAnkleX = scaleAngle(pose.rAnkleX, base.rAnkleX);
    }

    // 2. 水平镜像翻转（可一键派生反向勾拳 / 反向肩撞）
    if (mod.mirror) {
      pose.pelvisYaw = -pose.pelvisYaw;
      pose.pelvisRoll = -pose.pelvisRoll;
      pose.torsoYaw = -pose.torsoYaw;
      pose.torsoRoll = -pose.torsoRoll;
      if (pose.headYaw !== undefined) pose.headYaw = -pose.headYaw;
      pose.headRoll = -pose.headRoll;

      const tShX = pose.rShX, tShY = pose.rShY, tShZ = pose.rShZ;
      const tElX = pose.rElX, tElY = pose.rElY, tFiX = pose.rFistX;
      pose.rShX = pose.lShX; pose.rShY = -pose.lShY; pose.rShZ = -pose.lShZ;
      pose.rElX = pose.lElX; pose.rElY = -pose.lElY; pose.rFistX = pose.lFistX;
      pose.lShX = tShX; pose.lShY = -tShY; pose.lShZ = -tShZ;
      pose.lElX = tElX; pose.lElY = -tElY; pose.lFistX = tFiX;

      const tLegX = pose.rLegX, tLegZ = pose.rLegZ, tKnX = pose.rKneeX, tAnX = pose.rAnkleX;
      pose.rLegX = pose.lLegX; pose.rLegZ = -pose.lLegZ; pose.rKneeX = pose.lKneeX; pose.rAnkleX = pose.lAnkleX;
      pose.lLegX = tLegX; pose.lLegZ = -tLegZ; pose.lKneeX = tKnX; pose.lAnkleX = tAnX;
    }

    // 3. 骨盆重心高度偏移 + 按 bodyScale.height 等比缩放（KO 地面阶段不叠加战姿偏移）
    const yOff = meta.wholeBodyGround ? 0 : mod.pelvisYOffset;
    pose.pelvisY = Math.max(0.28, (pose.pelvisY + yOff) * hScale);

    // 4. 严格解剖学限位：杜绝肘关节与膝关节在高 amplitude 下反折！
    pose.lElX = THREE.MathUtils.clamp(pose.lElX, -2.55, -0.02);
    pose.rElX = THREE.MathUtils.clamp(pose.rElX, -2.55, -0.02);
    pose.lKneeX = THREE.MathUtils.clamp(pose.lKneeX, 0.02, 2.25);
    pose.rKneeX = THREE.MathUtils.clamp(pose.rKneeX, 0.02, 2.25);

    return pose;
  }

  private computeTargetPose(
    state: MechaRenderState,
    t: number,
    poseId: InternalPoseId,
    tempoScale: number,
  ): PoseTarget {
    const rawP = state.action === 'ult_recovery' ? 1 : Math.min(1, Math.max(0, state.actionProgress));
    const p =
      Math.abs(tempoScale - 1.0) < 1e-6 || rawP <= 0 || rawP >= 1
        ? rawP
        : Math.min(1, Math.max(0, Math.pow(rawP, 1 / Math.max(0.25, tempoScale))));
    const phaseOff = this.def.animProfile.idlePhaseOffset;
    const bounce = Math.sin(t * 5.2 + phaseOff);
    const guardBob = Math.sin(t * 2.6 + phaseOff);

    // 默认综合格斗 / 拳击实战待机架势（双膝微屈沉重心、双拳护颌、侧身 22°、富有弹性律动）
    const target = createCombatStancePose();
    target.pelvisY = 1.82 + bounce * 0.036;
    target.torsoYaw = -0.38 + guardBob * 0.04;
    target.rShX = -0.68 + bounce * 0.04;
    target.lShX = -0.94 - bounce * 0.04;
    target.lKneeX = 0.48 - bounce * 0.06;
    target.rKneeX = 0.16 - bounce * 0.04;

    const sinY = Math.sin(state.yaw);
    const cosY = Math.cos(state.yaw);
    const localForward = state.velocity.x * sinY + state.velocity.z * cosY;
    const localSide = state.velocity.x * cosY - state.velocity.z * sinY;
    const horizSpeed = Math.hypot(state.velocity.x, state.velocity.z);

    switch (poseId) {
      case 'idle_stance':
        if (this.def.assembly.forearmStyle === 'gauntlet') {
          // v5.5 Keep BOTH Valkyrie crescent gauntlets lowered & outboard with clean daylight separation from her helmet at 0°!
          target.rShX = -0.82 + bounce * 0.04;
          target.rShY = 0.14;
          target.rShZ = -0.28;
          target.rElX = -1.24;
          target.rElY = 0.22;

          target.lShX = -0.66 - bounce * 0.04;
          target.lShY = -0.16;
          target.lShZ = 0.56;
          target.lElX = -0.96;
          target.lElY = -0.18;
        }
        break;

      case 'locomotion_run': {
        // 实战高速步法 / 冲刺前倾跑步摆臂！
        const fwdNorm = THREE.MathUtils.clamp(localForward / 12, -1, 1);
        const sideNorm = THREE.MathUtils.clamp(localSide / 12, -1, 1);
        const speedWeight = THREE.MathUtils.clamp(horizSpeed / 6.0, 0.25, 1.0);
        const strideFreq = 8.4 + Math.min(horizSpeed, 16) * 0.42;
        const stride = Math.sin(t * strideFreq + phaseOff);
        const strideCos = Math.cos(t * strideFreq + phaseOff);

        target.pelvisY = 1.76 + Math.abs(strideCos) * 0.08 * speedWeight;
        target.pelvisPitch = 0.14 + fwdNorm * 0.28;
        target.pelvisRoll = -sideNorm * 0.22;
        target.torsoPitch = 0.14 + Math.max(0, fwdNorm) * 0.14;
        target.torsoYaw = -0.18 * (1 - speedWeight) + stride * 0.24 * speedWeight;

        const amp = 0.68 * speedWeight;
        target.lLegX = -0.18 + stride * amp;
        target.rLegX = -0.18 - stride * amp;
        target.lKneeX = 0.42 + Math.max(0, -strideCos) * 0.78 * speedWeight;
        target.rKneeX = 0.42 + Math.max(0, strideCos) * 0.78 * speedWeight;
        target.lAnkleX = -0.16 + Math.max(0, stride) * 0.24;
        target.rAnkleX = -0.16 + Math.max(0, -stride) * 0.24;

        target.lShX = -0.82 - stride * 0.56 * speedWeight;
        target.lElX = -1.68 + Math.max(0, -stride) * 0.35;
        target.rShX = -0.82 + stride * 0.56 * speedWeight;
        target.rElX = -1.68 + Math.max(0, stride) * 0.35;
        break;
      }

      case 'dash_burst': {
        // 猎豹级低伏极速突进（前倾 35°+，如贴地炮弹爆发冲刺）
        const bank = THREE.MathUtils.clamp(-localSide / 16, -0.42, 0.42);
        target.pelvisY = 1.56;
        target.pelvisPitch = 0.56;
        target.pelvisRoll = bank;
        target.torsoPitch = 0.24;
        target.torsoYaw = -0.22;
        target.headPitch = -0.58;

        target.lShX = -0.55;
        target.lShZ = 0.35;
        target.lElX = -1.25;
        target.rShX = 0.72;
        target.rShZ = -0.38;
        target.rElX = -0.65;

        target.lLegX = -0.78;
        target.lKneeX = 1.18;
        target.rLegX = 0.68;
        target.rKneeX = 0.46;
        target.rAnkleX = 0.35;
        break;
      }

      case 'combo_jab': {
        // 左拳极速刺拳 Jab：左肩猛送、躯干向右拧转、右拳死死护颌！
        const snap =
          p < 0.20
            ? 0
            : p < 0.56
              ? easeOutExpo((p - 0.20) / 0.36)
              : 1 - easeInOutQuad((p - 0.56) / 0.44);
        const coil = p < 0.20 ? p / 0.20 : 0;

        target.pelvisY = THREE.MathUtils.lerp(1.82, 1.72, snap);
        target.pelvisPitch = THREE.MathUtils.lerp(0.10, 0.24, snap);
        target.torsoPitch = THREE.MathUtils.lerp(0.12, 0.18, snap);
        target.torsoYaw = THREE.MathUtils.lerp(-0.22 + coil * 0.14, -0.78, snap);

        target.lShX = THREE.MathUtils.lerp(-0.88, -1.58, snap);
        target.lShY = THREE.MathUtils.lerp(-0.20, -0.32, snap);
        target.lShZ = THREE.MathUtils.lerp(-0.14, -0.10, snap);
        target.lElX = THREE.MathUtils.lerp(-1.68, -0.05, snap);
        target.lElY = THREE.MathUtils.lerp(-0.25, -0.85, snap);

        target.rShX = -0.64;
        target.rShY = 0.36;
        target.rShZ = 0.20;
        target.rElX = -2.02;

        target.lLegX = THREE.MathUtils.lerp(-0.34, -0.58, snap);
        target.lKneeX = THREE.MathUtils.lerp(0.48, 0.72, snap);
        target.lAnkleX = THREE.MathUtils.lerp(-0.22, -0.32, snap);
        target.rLegX = THREE.MathUtils.lerp(0.12, 0.14, snap);
        target.rKneeX = THREE.MathUtils.lerp(0.14, 0.10, snap);
        target.rAnkleX = THREE.MathUtils.lerp(-0.34, -0.42, snap);
        break;
      }

      case 'combo_hook': {
        // 右拳大弧度重勾拳 Cross / Power Hook：后脚蹬地腰胯爆发旋转 > 65°！
        const windup = p < 0.24 ? easeInOutQuad(p / 0.24) : 1;
        const swing =
          p < 0.24
            ? 0
            : p < 0.66
              ? easeOutExpo((p - 0.24) / 0.42)
              : 1 - easeInOutQuad((p - 0.66) / 0.34) * 0.35;

        target.pelvisY = THREE.MathUtils.lerp(1.74, 1.78, swing);
        target.pelvisPitch = THREE.MathUtils.lerp(0.12, 0.22, swing);
        target.pelvisYaw = THREE.MathUtils.lerp(-0.28 * windup, 0.42, swing);
        target.torsoYaw = THREE.MathUtils.lerp(-0.64 * windup, 0.88, swing);
        target.torsoPitch = THREE.MathUtils.lerp(0.10, 0.22, swing);
        target.torsoRoll = THREE.MathUtils.lerp(0.14 * windup, -0.16, swing);

        target.rShX = THREE.MathUtils.lerp(-0.92, -1.52, swing);
        target.rShY = THREE.MathUtils.lerp(-0.88 * windup, 0.96, swing);
        target.rShZ = THREE.MathUtils.lerp(-0.86 * windup, 0.28, swing);
        target.rElX = THREE.MathUtils.lerp(-1.38, -0.74, swing);
        target.rElY = THREE.MathUtils.lerp(0.25, 0.72, swing);

        target.lShX = THREE.MathUtils.lerp(-0.98, 0.24, swing);
        target.lShZ = THREE.MathUtils.lerp(-0.14, 0.38, swing);
        target.lElX = -1.78;

        target.lLegX = THREE.MathUtils.lerp(-0.34, -0.64, swing);
        target.lKneeX = THREE.MathUtils.lerp(0.48, 0.78, swing);
        target.lAnkleX = THREE.MathUtils.lerp(-0.22, -0.36, swing);
        target.rLegX = THREE.MathUtils.lerp(0.12, 0.16, swing);
        target.rKneeX = THREE.MathUtils.lerp(0.14, 0.08, swing);
        target.rAnkleX = THREE.MathUtils.lerp(-0.34, -0.46, swing);
        break;
      }

      case 'combo_uppercut': {
        // 下潜爆裂上勾拳 Uppercut：前 28% 深蹲蓄势，随后双腿蹬地轰出冲天上勾重拳！
        const crouch = p < 0.28 ? easeInOutQuad(p / 0.28) : 1;
        const launch = p < 0.28 ? 0 : easeOutBack(Math.min(1, (p - 0.28) / 0.38));
        const launchClamped = THREE.MathUtils.clamp(launch, 0, 1.12);

        target.pelvisY = THREE.MathUtils.lerp(
          THREE.MathUtils.lerp(1.82, 1.34, crouch),
          2.14,
          Math.min(1, launchClamped),
        );
        target.pelvisPitch = THREE.MathUtils.lerp(0.32 * crouch, -0.14, Math.min(1, launchClamped));
        target.torsoPitch = THREE.MathUtils.lerp(0.42 * crouch, -0.28, Math.min(1, launchClamped));
        target.torsoYaw = THREE.MathUtils.lerp(-0.68 * crouch, 0.84, Math.min(1, launchClamped));
        target.torsoRoll = THREE.MathUtils.lerp(0.24 * crouch, -0.22, Math.min(1, launchClamped));

        target.rShX = THREE.MathUtils.lerp(0.34 * crouch, -2.35, launchClamped);
        target.rShY = THREE.MathUtils.lerp(-0.42 * crouch, 0.56, Math.min(1, launchClamped));
        target.rShZ = THREE.MathUtils.lerp(-0.32 * crouch, 0.22, Math.min(1, launchClamped));
        target.rElX = THREE.MathUtils.lerp(-1.42, -0.92, Math.min(1, launchClamped));
        target.rElY = -0.45;

        target.lShX = THREE.MathUtils.lerp(-0.65, 0.42, Math.min(1, launchClamped));
        target.lShZ = 0.46;
        target.lElX = -1.65;

        target.lLegX = THREE.MathUtils.lerp(-0.88 * crouch, -0.16, Math.min(1, launchClamped));
        target.lKneeX = THREE.MathUtils.lerp(1.36 * crouch, 0.16, Math.min(1, launchClamped));
        target.rLegX = THREE.MathUtils.lerp(0.68 * crouch, 0.24, Math.min(1, launchClamped));
        target.rKneeX = THREE.MathUtils.lerp(1.22 * crouch, 0.14, Math.min(1, launchClamped));
        break;
      }

      case 'flying_knee': {
        // 凌厉飞膝 + 超人突刺重拳（原 Valkyrie dash_attack 精确原语）
        const prep = p < 0.22 ? p / 0.22 : 1;
        const thrust = p < 0.22 ? 0 : easeOutExpo(Math.min(1, (p - 0.22) / 0.46));

        target.pelvisY = THREE.MathUtils.lerp(1.56, 1.98, thrust);
        target.pelvisPitch = THREE.MathUtils.lerp(0.46 * prep, 0.54, thrust);
        target.torsoPitch = 0.24;
        target.torsoYaw = THREE.MathUtils.lerp(-0.56 * prep, 0.78, thrust);
        target.headPitch = -0.52;

        target.lLegX = THREE.MathUtils.lerp(-0.35, -1.48, thrust);
        target.lKneeX = THREE.MathUtils.lerp(0.65, 1.78, thrust);
        target.rLegX = THREE.MathUtils.lerp(0.42, 0.78, thrust);
        target.rKneeX = THREE.MathUtils.lerp(0.55, 0.26, thrust);
        target.rShX = THREE.MathUtils.lerp(0.45 * prep, -1.62, thrust);
        target.rElX = THREE.MathUtils.lerp(-1.45, -0.05, thrust);
        target.lShX = THREE.MathUtils.lerp(-0.85, 0.88, thrust);
        target.lShZ = 0.42;
        target.lElX = -0.75;
        break;
      }

      case 'low_lunge': {
        // v5.5 Ronin flat needle-straight katana thrust! (low fencing tsuki lunge)
        const prep = p < 0.20 ? easeInOutQuad(p / 0.20) : 1;
        const thrust = p < 0.20 ? 0 : easeOutExpo(Math.min(1, (p - 0.20) / 0.44));

        target.pelvisY = THREE.MathUtils.lerp(1.52, 1.58, thrust);
        target.pelvisPitch = THREE.MathUtils.lerp(0.32 * prep, 0.46, thrust);
        target.torsoPitch = THREE.MathUtils.lerp(0.20 * prep, 0.14, thrust);
        target.torsoYaw = THREE.MathUtils.lerp(-0.68 * prep, 0.88, thrust);
        target.headPitch = -0.46;

        // Right arm locks ramrod-straight horizontal along +Z driving the 2.55m katana like a needle!
        target.rShX = THREE.MathUtils.lerp(0.42 * prep, -1.57, thrust);
        target.rShY = THREE.MathUtils.lerp(-0.56 * prep, 0.10, thrust);
        target.rShZ = THREE.MathUtils.lerp(-0.18 * prep, 0.04, thrust);
        target.rElX = THREE.MathUtils.lerp(-1.52, -0.02, thrust);
        target.rElY = THREE.MathUtils.lerp(0.20, 0.0, thrust);

        // Left arm balances back across hip scabbard
        target.lShX = THREE.MathUtils.lerp(-0.62, 0.72, thrust);
        target.lShY = -0.26;
        target.lShZ = 0.56;
        target.lElX = -0.58;

        target.lLegX = THREE.MathUtils.lerp(-0.58, -0.88, thrust);
        target.lKneeX = THREE.MathUtils.lerp(0.92, 1.12, thrust);
        target.rLegX = THREE.MathUtils.lerp(0.50, 0.90, thrust);
        target.rKneeX = 0.20;
        target.rAnkleX = 0.34 * thrust;
        break;
      }

      case 'shoulder_ram': {
        // v5.5 Titan angled bulldozer shield-ram cowcatcher charge!
        const coil = p < 0.20 ? easeInOutQuad(p / 0.20) : 1;
        const ram =
          p < 0.20
            ? 0
            : p < 0.76
              ? easeOutExpo((p - 0.20) / 0.38)
              : 1 - easeInOutQuad((p - 0.76) / 0.24) * 0.45;

        target.pelvisY = THREE.MathUtils.lerp(1.74 - 0.24 * coil, 1.48, ram);
        target.pelvisPitch = THREE.MathUtils.lerp(0.20 * coil, 0.50, ram);
        target.torsoPitch = THREE.MathUtils.lerp(0.18 * coil, 0.28, ram);
        // Deep wedge twist presenting left colossal bunker shoulder + curved blast shield-ram straight ahead!
        target.torsoYaw = THREE.MathUtils.lerp(0.58 * coil, -0.96, ram);
        target.torsoRoll = THREE.MathUtils.lerp(-0.14 * coil, 0.24, ram);
        target.headPitch = -0.34;

        // Left curved blast shield-ram angled dead-front like a locomotive cowcatcher plow
        target.lShX = THREE.MathUtils.lerp(-0.88, -1.36, ram);
        target.lShY = THREE.MathUtils.lerp(-0.24, -0.82, ram);
        target.lShZ = THREE.MathUtils.lerp(-0.18, -0.26, ram);
        target.lElX = THREE.MathUtils.lerp(-1.58, -1.62, ram);
        target.lElY = -0.85 * ram;

        // Right pile-bunker arm cocked rear-low behind heavy chassis ready to follow up
        target.rShX = THREE.MathUtils.lerp(-0.42, 0.82, ram);
        target.rShY = 0.14;
        target.rShZ = -0.34;
        target.rElX = -1.24;

        target.lLegX = THREE.MathUtils.lerp(-0.48, -0.86, ram);
        target.lLegZ = 0.24;
        target.lKneeX = THREE.MathUtils.lerp(0.76, 1.14, ram);
        target.rLegX = THREE.MathUtils.lerp(0.42, 0.84, ram);
        target.rLegZ = -0.24;
        target.rKneeX = THREE.MathUtils.lerp(0.58, 0.24, ram);
        target.rAnkleX = 0.30 * ram;
        break;
      }

      case 'phase_strike': {
        // v5.5 Phantom aerial X-cut twin reverse-grip blade cross-slash!
        const crouch = p < 0.20 ? easeInOutQuad(p / 0.20) : 1;
        const slash =
          p < 0.20
            ? 0
            : p < 0.70
              ? easeOutExpo((p - 0.20) / 0.32)
              : 1 - easeInOutQuad((p - 0.70) / 0.30) * 0.35;

        target.pelvisY = THREE.MathUtils.lerp(1.84 - 0.28 * crouch, 1.98, slash);
        target.pelvisPitch = THREE.MathUtils.lerp(0.38 * crouch, 0.52, slash);
        target.torsoPitch = THREE.MathUtils.lerp(0.22 * crouch, 0.20, slash);
        target.torsoYaw = THREE.MathUtils.lerp(-0.56 * crouch, 0.24, slash);
        target.torsoRoll = THREE.MathUtils.lerp(0.14 * crouch, -0.10, slash);
        target.headPitch = -0.52;

        // Wide coil -> twin 2.15m blades whip diagonally across center forming a crisp mid-air X-cut!
        target.rShX = THREE.MathUtils.lerp(-0.85, -1.66, slash);
        target.rShY = THREE.MathUtils.lerp(-0.96 * crouch, 0.78, slash);
        target.rShZ = THREE.MathUtils.lerp(-0.82 * crouch, 0.28, slash);
        target.rElX = THREE.MathUtils.lerp(-1.18, -0.18, slash);
        target.rElY = THREE.MathUtils.lerp(0.10, 0.96, slash);

        target.lShX = THREE.MathUtils.lerp(-0.82, -1.36, slash);
        target.lShY = THREE.MathUtils.lerp(0.96 * crouch, -0.78, slash);
        target.lShZ = THREE.MathUtils.lerp(0.82 * crouch, -0.28, slash);
        target.lElX = THREE.MathUtils.lerp(-1.18, -0.22, slash);
        target.lElY = THREE.MathUtils.lerp(-0.10, -0.96, slash);

        target.lLegX = THREE.MathUtils.lerp(-0.62, -0.92, slash);
        target.lKneeX = THREE.MathUtils.lerp(1.04, 1.38, slash);
        target.rLegX = THREE.MathUtils.lerp(0.58, 0.88, slash);
        target.rKneeX = THREE.MathUtils.lerp(0.48, 0.26, slash);
        target.rAnkleX = 0.48 * slash;
        break;
      }

      case 'spin_kick': {
        // 360° 腾空回旋飞踢！
        if (p < 0.15) {
          const k = easeInOutQuad(p / 0.15);
          target.pelvisY = THREE.MathUtils.lerp(1.82, 1.54, k);
          target.pelvisYaw = -0.42 * k;
          target.pelvisPitch = 0.24 * k;
          target.lLegX = -0.58 * k;
          target.lKneeX = 0.95 * k;
          target.rLegX = 0.48 * k;
          target.rKneeX = 0.88 * k;
        } else if (p < 0.84) {
          const spinT = (p - 0.15) / 0.69;
          const kickPeak = Math.sin(spinT * Math.PI);
          target.pelvisYaw = THREE.MathUtils.lerp(-0.42, Math.PI * 2, easeInOutQuad(spinT));
          target.pelvisY = 2.02 + kickPeak * 0.34;
          target.pelvisPitch = -0.24 * kickPeak;
          target.pelvisRoll = -0.42 * kickPeak;
          target.torsoPitch = 0.14;
          target.torsoYaw = 0.38 * kickPeak;

          target.rLegX = THREE.MathUtils.lerp(-0.35, -1.52, kickPeak);
          target.rLegZ = THREE.MathUtils.lerp(-0.14, -0.62, kickPeak);
          target.rKneeX = THREE.MathUtils.lerp(0.55, 0.04, kickPeak);
          target.rAnkleX = 0.55 * kickPeak;

          target.lLegX = THREE.MathUtils.lerp(-0.35, -0.82, kickPeak);
          target.lKneeX = THREE.MathUtils.lerp(0.55, 1.72, kickPeak);

          target.rShX = -0.78;
          target.rShZ = 0.36;
          target.rElX = -1.85;
          target.lShX = -0.78;
          target.lShZ = -0.36;
          target.lElX = -1.85;
        } else {
          const landT = easeOutExpo((p - 0.84) / 0.16);
          target.pelvisYaw = Math.PI * 2;
          target.pelvisY = THREE.MathUtils.lerp(1.62, 1.82, landT);
          target.pelvisPitch = THREE.MathUtils.lerp(0.28, 0.08, landT);
          target.lKneeX = THREE.MathUtils.lerp(0.95, 0.52, landT);
          target.rKneeX = THREE.MathUtils.lerp(0.88, 0.46, landT);
        }
        break;
      }

      case 'aerial_slam': {
        // 高空纵跃 Meteor 下砸重拳！
        if (p < 0.46) {
          const rise = easeInOutQuad(p / 0.46);
          target.pelvisY = 1.92 + Math.sin(rise * Math.PI * 0.5) * 0.24;
          target.pelvisPitch = THREE.MathUtils.lerp(0.18, -0.28, rise);
          target.torsoPitch = THREE.MathUtils.lerp(0.10, -0.38, rise);
          target.torsoYaw = 0;

          target.rShX = THREE.MathUtils.lerp(-0.85, -2.86, rise);
          target.rShZ = THREE.MathUtils.lerp(0.15, 0.24, rise);
          target.rElX = THREE.MathUtils.lerp(-1.65, -0.38, rise);

          target.lShX = THREE.MathUtils.lerp(-0.92, -2.86, rise);
          target.lShZ = THREE.MathUtils.lerp(-0.15, -0.24, rise);
          target.lElX = THREE.MathUtils.lerp(-1.55, -0.38, rise);

          target.lLegX = -0.78 * rise;
          target.lKneeX = 1.48 * rise;
          target.rLegX = -0.52 * rise;
          target.rKneeX = 1.25 * rise;
        } else if (p < 0.76) {
          const slam = easeOutExpo((p - 0.46) / 0.30);
          target.pelvisY = THREE.MathUtils.lerp(2.12, 1.22, slam);
          target.pelvisPitch = THREE.MathUtils.lerp(-0.28, 0.54, slam);
          target.torsoPitch = THREE.MathUtils.lerp(-0.38, 0.52, slam);
          target.torsoYaw = THREE.MathUtils.lerp(0, 0.32, slam);
          target.headPitch = -0.35 * slam;

          target.rShX = THREE.MathUtils.lerp(-2.86, -0.46, slam);
          target.rShZ = THREE.MathUtils.lerp(0.24, 0.12, slam);
          target.rElX = THREE.MathUtils.lerp(-0.38, -0.10, slam);

          target.lShX = THREE.MathUtils.lerp(-2.86, -0.68, slam);
          target.lShZ = THREE.MathUtils.lerp(-0.24, -0.18, slam);
          target.lElX = THREE.MathUtils.lerp(-0.38, -0.36, slam);

          target.lLegX = THREE.MathUtils.lerp(-0.78, -1.08, slam);
          target.lKneeX = THREE.MathUtils.lerp(1.48, 1.72, slam);
          target.rLegX = THREE.MathUtils.lerp(-0.52, 0.58, slam);
          target.rKneeX = THREE.MathUtils.lerp(1.25, 1.32, slam);
        } else {
          const rec = easeInOutQuad((p - 0.76) / 0.24);
          target.pelvisY = THREE.MathUtils.lerp(1.22, 1.82, rec);
          target.pelvisPitch = THREE.MathUtils.lerp(0.54, 0.08, rec);
          target.torsoPitch = THREE.MathUtils.lerp(0.52, 0.12, rec);
          target.rShX = THREE.MathUtils.lerp(-0.46, -0.68, rec);
          target.rElX = THREE.MathUtils.lerp(-0.10, -1.88, rec);
          target.lShX = THREE.MathUtils.lerp(-0.68, -0.94, rec);
          target.lElX = THREE.MathUtils.lerp(-0.36, -1.58, rec);
          target.lLegX = THREE.MathUtils.lerp(-1.08, -0.34, rec);
          target.lKneeX = THREE.MathUtils.lerp(1.72, 0.52, rec);
          target.rLegX = THREE.MathUtils.lerp(0.58, 0.32, rec);
          target.rKneeX = THREE.MathUtils.lerp(1.32, 0.46, rec);
        }
        break;
      }

      case 'fist_clash': {
        const strain = Math.sin(t * 74.0 + phaseOff) * 0.032;
        const strain2 = Math.cos(t * 62.0 + phaseOff) * 0.024;
        const pushPulse = Math.sin(p * Math.PI * 3.0) * 0.05;

        target.pelvisY = 1.66 + strain * 0.4;
        target.pelvisPitch = 0.28 + pushPulse;
        target.torsoPitch = 0.22 + strain;
        target.torsoYaw = 0.78 + strain2;
        target.torsoRoll = -0.10;
        target.headPitch = -0.28;

        target.rShX = -1.58 + strain;
        target.rShY = 0.24 + strain2;
        target.rShZ = 0.06;
        target.rElX = -0.04 + Math.abs(strain) * 0.5;
        target.rElY = 0.65;

        target.lShX = 0.54 + strain2;
        target.lShZ = 0.52;
        target.lElX = -1.32;

        target.lLegX = -0.74;
        target.lLegZ = 0.18;
        target.lKneeX = 0.96;
        target.lAnkleX = -0.24;
        target.rLegX = 0.72;
        target.rLegZ = -0.18;
        target.rKneeX = 0.22;
        target.rAnkleX = 0.22;
        break;
      }

      case 'guard': {
        const hitRecoil = this.localShieldHit * 0.22;
        const hitVib = this.localShieldHit > 0.05 ? Math.sin(t * 85.0) * 0.05 * this.localShieldHit : 0;

        target.pelvisY = 1.64 - hitRecoil * 0.16;
        target.pelvisPitch = 0.18 - hitRecoil * 0.5;
        target.torsoPitch = 0.18 - hitRecoil * 0.75 + hitVib;
        target.torsoYaw = -0.16 + hitVib * 1.4;
        target.headPitch = 0.14;

        target.lShX = -1.32 + hitRecoil * 0.55;
        target.lShY = -0.56;
        target.lShZ = -0.58;
        target.lElX = -1.78;
        target.lElY = -0.52;

        target.rShX = -1.24 + hitRecoil * 0.55;
        target.rShY = 0.56;
        target.rShZ = 0.58;
        target.rElX = -1.84;
        target.rElY = 0.52;

        target.lLegX = -0.52;
        target.lLegZ = 0.20;
        target.lKneeX = 0.68;
        target.lAnkleX = -0.30;
        target.rLegX = 0.12;
        target.rLegZ = -0.20;
        target.rKneeX = 0.12;
        target.rAnkleX = -0.38;
        break;
      }

      case 'parry_counter': {
        if (p < 0.30) {
          const slip = easeOutExpo(p / 0.30);
          target.pelvisY = THREE.MathUtils.lerp(1.66, 1.58, slip);
          target.pelvisPitch = THREE.MathUtils.lerp(0.18, 0.22, slip);
          target.torsoPitch = THREE.MathUtils.lerp(0.18, 0.26, slip);
          target.torsoRoll = THREE.MathUtils.lerp(0.14, 0.46, slip);
          target.torsoYaw = THREE.MathUtils.lerp(-0.28, -0.56, slip);
          target.headRoll = THREE.MathUtils.lerp(0.08, 0.28, slip);

          target.lShX = THREE.MathUtils.lerp(-1.26, -1.24, slip);
          target.lShY = THREE.MathUtils.lerp(-0.22, 0.42, slip);
          target.lShZ = THREE.MathUtils.lerp(-0.26, -0.14, slip);
          target.lElX = -1.12;
          target.rShX = -0.32;
          target.rShY = THREE.MathUtils.lerp(-0.20, -0.35, slip);
          target.rShZ = -0.16;
          target.rElX = -1.96;

          target.lLegX = -0.58;
          target.lKneeX = 0.96;
          target.rLegX = 0.52;
          target.rKneeX = 0.88;
        } else {
          const counter = easeOutExpo(Math.min(1, (p - 0.30) / 0.38));
          target.pelvisY = THREE.MathUtils.lerp(1.58, 1.80, counter);
          target.pelvisPitch = THREE.MathUtils.lerp(0.22, 0.32, counter);
          target.torsoPitch = THREE.MathUtils.lerp(0.26, 0.16, counter);
          target.torsoRoll = THREE.MathUtils.lerp(0.46, -0.14, counter);
          target.torsoYaw = THREE.MathUtils.lerp(-0.56, 0.98, counter);

          target.rShX = THREE.MathUtils.lerp(-0.32, -1.62, counter);
          target.rShY = THREE.MathUtils.lerp(-0.35, 0.28, counter);
          target.rShZ = THREE.MathUtils.lerp(-0.12, 0.12, counter);
          target.rElX = THREE.MathUtils.lerp(-1.96, -0.04, counter);
          target.rElY = 0.72 * counter;

          target.lShX = THREE.MathUtils.lerp(-1.12, -0.36, counter);
          target.lShY = THREE.MathUtils.lerp(0.32, 0.14, counter);
          target.lShZ = THREE.MathUtils.lerp(-0.10, 0.18, counter);
          target.lElX = THREE.MathUtils.lerp(-1.35, -2.02, counter);

          target.lLegX = -0.64;
          target.lKneeX = 0.82;
          target.rLegX = 0.66;
          target.rKneeX = 0.26;
        }
        break;
      }

      case 'skid_knockback': {
        if (state.isKnockdown) return sampleFall(rawP, true);
        const skidVib = Math.sin(t * 58.0) * 0.025 * (1 - p * 0.5);
        const brace = Math.sin(Math.min(1, p / 0.85) * Math.PI * 0.5);

        target.pelvisY = 1.50 + skidVib;
        target.pelvisPitch = -0.44 * brace;
        target.torsoPitch = -0.18 * brace + skidVib;
        target.torsoYaw = -0.16;
        target.headPitch = 0.36;

        target.rShX = -0.62;
        target.rShZ = -0.88;
        target.rElX = -0.52;
        target.lShX = -0.70;
        target.lShZ = 0.88;
        target.lElX = -0.48;

        target.lLegX = -0.86;
        target.lLegZ = 0.24;
        target.lKneeX = 0.96;
        target.lAnkleX = -0.42;
        target.rLegX = -0.70;
        target.rLegZ = -0.24;
        target.rKneeX = 0.88;
        target.rAnkleX = -0.38;
        break;
      }

      case 'valk_ult_charge': {
        // 圣洁浮空升起 + 双翼/双臂大展 + 昂首目镜直视低机位镜头
        const charge = Math.max(state.chargeRatio, state.fistChargeGlow ?? 0, p);
        const rise = easeOutExpo(Math.min(1, p / 0.55));
        const hover = Math.sin(t * 4.2) * 0.045;
        const vib = Math.sin(t * 48.0) * (0.008 + charge * 0.016);

        target.pelvisY = THREE.MathUtils.lerp(1.86, 2.18, rise) + hover;
        target.pelvisPitch = -0.06;
        target.torsoPitch = THREE.MathUtils.lerp(-0.04, -0.16, rise) + vib * 0.3;
        target.torsoYaw = THREE.MathUtils.lerp(-0.18, 0.06, rise);
        target.torsoRoll = Math.sin(t * 2.6) * 0.03;
        target.headPitch = THREE.MathUtils.lerp(-0.06, -0.22, rise);
        target.headYaw = THREE.MathUtils.lerp(0.18, -0.06, rise);

        // 双臂如炽天使羽翼般大角度向两侧展开 (rShZ < 0 外展, lShZ > 0 外展)
        target.rShX = THREE.MathUtils.lerp(-0.28, -0.46, rise) + vib;
        target.rShY = -0.25;
        target.rShZ = THREE.MathUtils.lerp(-0.55, -1.16, rise);
        target.rElX = -0.26;
        target.rFistX = -0.10;

        target.lShX = THREE.MathUtils.lerp(-0.28, -0.46, rise) - vib;
        target.lShY = 0.25;
        target.lShZ = THREE.MathUtils.lerp(0.55, 1.16, rise);
        target.lElX = -0.26;
        target.lFistX = -0.10;

        // 双腿优雅微错浮空（配合 leaping: true 解除地面吸附）
        target.lLegX = 0.14;
        target.lLegZ = 0.12;
        target.lKneeX = 0.24;
        target.lAnkleX = 0.36;
        target.rLegX = -0.16;
        target.rLegZ = -0.12;
        target.rKneeX = 0.38;
        target.rAnkleX = 0.38;
        break;
      }

      case 'ronin_ult_charge': {
        // 深蹲居合拔刀蓄势：太刀横掠腰胸，低首蓄威随后骤然抬眸凌视镜头
        const charge = Math.max(state.chargeRatio, state.fistChargeGlow ?? 0, p);
        const coil = easeOutExpo(Math.min(1, p / 0.32));
        const headRise = easeInOutQuad(THREE.MathUtils.clamp((p - 0.30) / 0.45, 0, 1));
        const vib = Math.sin(t * 62.0) * (0.008 + charge * 0.018);

        target.pelvisY = THREE.MathUtils.lerp(1.52, 1.38, coil);
        target.pelvisPitch = 0.26;
        target.torsoPitch = THREE.MathUtils.lerp(0.28, 0.16, headRise);
        target.torsoYaw = THREE.MathUtils.lerp(-0.62, -0.84, coil) + vib * 0.35;
        target.torsoRoll = -0.08;

        // 兜盔压低藏锋 -> 中段凛然抬眸直锁镜头！
        target.headPitch = THREE.MathUtils.lerp(0.24, -0.18, headRise);
        target.headYaw = THREE.MathUtils.lerp(0.28, 0.56, headRise);
        target.headRoll = 0.05;

        // 右手斜跨左胯按柄拔刀 (rShZ > 0 向胸前内收)
        target.rShX = THREE.MathUtils.lerp(-0.34, -0.58, headRise) + vib;
        target.rShY = -0.78;
        target.rShZ = 0.28;
        target.rElX = THREE.MathUtils.lerp(-1.82, -1.36, headRise);
        target.rElY = 0.52;
        target.rFistX = 0.12;

        // 左手扣住腰际刀鞘 (lShZ < 0 向腰腹内收)
        target.lShX = -0.34;
        target.lShY = -0.52;
        target.lShZ = -0.18;
        target.lElX = -1.56;
        target.lElY = -0.20;

        target.lLegX = -0.84;
        target.lLegZ = 0.28;
        target.lKneeX = 1.24;
        target.lAnkleX = -0.38;
        target.rLegX = 0.64;
        target.rLegZ = -0.28;
        target.rKneeX = 0.88;
        target.rAnkleX = -0.18;
        break;
      }

      case 'titan_ult_charge': {
        // 巨兽宽步扎马：先双拳砸击胸甲反应堆 -> 随后高举过顶双桩轰鸣对撞前压
        const charge = Math.max(state.chargeRatio, state.fistChargeGlow ?? 0, p);
        const pound = Math.sin(t * 16.0) * 0.08 * (p < 0.45 ? 1 : 0);
        const raise = easeOutExpo(THREE.MathUtils.clamp((p - 0.42) / 0.36, 0, 1));
        const vib = Math.sin(t * 58.0) * (0.014 + charge * 0.028);

        target.pelvisY = THREE.MathUtils.lerp(1.70, 1.56, p);
        target.pelvisPitch = 0.22;
        target.torsoPitch = THREE.MathUtils.lerp(0.20, 0.32, raise) + pound * 0.5;
        target.torsoYaw = THREE.MathUtils.lerp(-0.20, 0.0, raise);
        target.torsoRoll = Math.sin(t * 12.0) * 0.02;
        target.headPitch = THREE.MathUtils.lerp(0.12, -0.24, raise);
        target.headYaw = 0;

        // 双臂：前段内扣捶胸堆 -> 后段举过头顶轰然对撞
        target.rShX = THREE.MathUtils.lerp(-1.16 + pound, -2.42, raise) + vib;
        target.rShY = THREE.MathUtils.lerp(0.46, 0.24, raise);
        target.rShZ = THREE.MathUtils.lerp(0.38, 0.34, raise);
        target.rElX = THREE.MathUtils.lerp(-1.48, -0.58, raise);
        target.rElY = THREE.MathUtils.lerp(0.30, 0.12, raise);

        target.lShX = THREE.MathUtils.lerp(-1.16 + pound, -2.42, raise) - vib;
        target.lShY = THREE.MathUtils.lerp(-0.46, -0.24, raise);
        target.lShZ = THREE.MathUtils.lerp(-0.38, -0.34, raise);
        target.lElX = THREE.MathUtils.lerp(-1.48, -0.58, raise);
        target.lElY = THREE.MathUtils.lerp(-0.30, -0.12, raise);

        target.lLegX = -0.56;
        target.lLegZ = 0.34;
        target.lKneeX = 0.86;
        target.lAnkleX = -0.28;
        target.rLegX = 0.48;
        target.rLegZ = -0.34;
        target.rKneeX = 0.68;
        target.rAnkleX = -0.22;
        break;
      }

      case 'phantom_ult_charge': {
        // 疾影低伏双刃 X 字交叉斩架 -> 瞬切翻转蓄势 -> 尾段翼展后掠准备瞬闪消失
        const charge = Math.max(state.chargeRatio, state.fistChargeGlow ?? 0, p);
        const crouch = easeOutExpo(Math.min(1, p / 0.24));
        const flipped = rawP >= 0.5455;
        const vanishCoil = easeOutExpo(THREE.MathUtils.clamp((p - 0.78) / 0.22, 0, 1));
        const vib = Math.sin(t * 82.0) * (0.010 + charge * 0.022);

        target.pelvisY = THREE.MathUtils.lerp(1.48, 1.34, crouch);
        target.pelvisPitch = 0.36;
        target.torsoPitch = 0.26 + vanishCoil * 0.18;
        target.torsoYaw = flipped ? 0.36 : -0.34;
        target.torsoRoll = flipped ? 0.14 : -0.14;
        target.headPitch = -0.36;
        target.headYaw = flipped ? -0.24 : 0.24;
        target.headRoll = flipped ? -0.10 : 0.10;

        // X 字交叉反握双刃 -> 瞬闪前双臂向后猛掠
        target.rShX = THREE.MathUtils.lerp(-1.24, 0.65, vanishCoil) + vib;
        target.rShY = THREE.MathUtils.lerp(0.56, -0.16, vanishCoil);
        target.rShZ = THREE.MathUtils.lerp(0.34, -0.78, vanishCoil);
        target.rElX = THREE.MathUtils.lerp(-1.16, -0.32, vanishCoil);
        target.rElY = THREE.MathUtils.lerp(0.45, 0.0, vanishCoil);

        target.lShX = THREE.MathUtils.lerp(-1.18, 0.65, vanishCoil) - vib;
        target.lShY = THREE.MathUtils.lerp(-0.56, 0.16, vanishCoil);
        target.lShZ = THREE.MathUtils.lerp(-0.34, 0.78, vanishCoil);
        target.lElX = THREE.MathUtils.lerp(-1.26, -0.32, vanishCoil);
        target.lElY = THREE.MathUtils.lerp(-0.45, 0.0, vanishCoil);

        target.lLegX = -0.92;
        target.lLegZ = 0.28;
        target.lKneeX = 1.36;
        target.lAnkleX = -0.42;
        target.rLegX = 0.72;
        target.rLegZ = -0.26;
        target.rKneeX = 0.94;
        target.rAnkleX = -0.20;
        break;
      }

      case 'ult_charge': {
        const charge = Math.max(state.chargeRatio, state.fistChargeGlow ?? 0, p);
        const vibAmp = 0.016 + charge * 0.036;
        const vib = Math.sin(t * 68.0) * vibAmp;
        const vib2 = Math.cos(t * 54.0) * vibAmp;

        target.pelvisY = 1.52;
        target.pelvisPitch = 0.22;
        target.torsoPitch = 0.16 + vib * 0.4;
        target.torsoYaw = -0.94 + vib * 0.8;
        target.torsoRoll = 0.14;
        target.headPitch = -0.18;

        target.lShX = -1.48 + vib2 * 0.5;
        target.lShY = -0.28;
        target.lShZ = -0.06;
        target.lElX = -0.16;

        target.rShX = 0.62 + vib;
        target.rShY = -0.46 + vib2;
        target.rShZ = -0.32;
        target.rElX = -1.52 + vib;
        target.rFistX = 0.15;

        target.lLegX = -0.78;
        target.lLegZ = 0.24;
        target.lKneeX = 1.12;
        target.lAnkleX = -0.32;
        target.rLegX = 0.68;
        target.rLegZ = -0.24;
        target.rKneeX = 0.78;
        target.rAnkleX = 0.12;
        break;
      }

      case 'ult_dash': {
        // v5.5 Valkyrie: twin crescent plasma gauntlets fuse straight forward forming a spearhead plasma lance!
        const blast = easeOutExpo(Math.min(1, p / 0.34));
        const trem = Math.sin(t * 78.0) * 0.018;

        target.pelvisY = 1.68;
        target.pelvisPitch = THREE.MathUtils.lerp(0.28, 0.62, blast);
        target.torsoPitch = THREE.MathUtils.lerp(0.18, 0.24, blast);
        target.torsoYaw = THREE.MathUtils.lerp(-0.42, 0.0, blast);
        target.headPitch = -0.62;

        // Both gauntlets drive straight forward converging symmetrically at centerline!
        target.rShX = THREE.MathUtils.lerp(0.42, -1.58, blast) + trem;
        target.rShY = THREE.MathUtils.lerp(-0.34, 0.24, blast);
        target.rShZ = THREE.MathUtils.lerp(-0.24, 0.14, blast);
        target.rElX = THREE.MathUtils.lerp(-1.52, -0.02, blast);
        target.rElY = 0.18 * blast;

        target.lShX = THREE.MathUtils.lerp(-1.38, -1.58, blast) - trem;
        target.lShY = THREE.MathUtils.lerp(0.34, -0.24, blast);
        target.lShZ = THREE.MathUtils.lerp(0.24, -0.14, blast);
        target.lElX = THREE.MathUtils.lerp(-0.42, -0.02, blast);
        target.lElY = -0.18 * blast;

        target.lLegX = THREE.MathUtils.lerp(-0.78, -0.86, blast);
        target.lKneeX = THREE.MathUtils.lerp(1.12, 0.94, blast);
        target.rLegX = THREE.MathUtils.lerp(0.68, 0.94, blast);
        target.rKneeX = THREE.MathUtils.lerp(0.78, 0.14, blast);
        target.rAnkleX = 0.44;
        break;
      }

      case 'shockwave_jab': {
        const snap = easeOutExpo(Math.min(1, p / 0.35));
        const back = p > 0.45 ? (p - 0.45) / 0.55 : 0;
        const w = snap * (1 - back * 0.65);

        target.torsoYaw = THREE.MathUtils.lerp(-0.34, -0.74, w);
        target.pelvisPitch = 0.16 * w;
        target.lShX = THREE.MathUtils.lerp(-0.94, -1.56, w);
        target.lElX = THREE.MathUtils.lerp(-1.58, -0.06, w);
        target.rShX = -0.64;
        target.rElX = -1.96;
        break;
      }

      case 'shockwave_straight': {
        const punch = easeOutExpo(Math.min(1, p / 0.28));
        const recoil = Math.exp(-p * 5.0);

        target.pelvisY = 1.72;
        target.pelvisPitch = 0.24 - 0.16 * recoil;
        target.torsoYaw = THREE.MathUtils.lerp(-0.78, 0.92, punch);
        target.rShX = THREE.MathUtils.lerp(0.42, -1.60, punch);
        target.rElX = THREE.MathUtils.lerp(-1.45, -0.04, punch);
        target.lShX = 0.65;
        target.lShZ = 0.45;
        target.lElX = -0.95;
        target.lLegX = -0.62;
        target.lKneeX = 0.82;
        target.rLegX = 0.64;
        target.rKneeX = 0.28;
        break;
      }

      case 'hitstun': {
        const flinch = Math.sin(p * Math.PI);
        target.pelvisY = 1.78 - flinch * 0.10;
        target.pelvisPitch = -0.28 * flinch;
        target.torsoPitch = -0.44 * flinch;
        target.torsoYaw = 0.42 * flinch;
        target.headPitch = -0.58 * flinch;

        target.rShX = -0.42 * flinch;
        target.rShZ = -0.78 * flinch;
        target.rElX = -0.75;
        target.lShX = -0.36 * flinch;
        target.lShZ = 0.78 * flinch;
        target.lElX = -0.75;
        break;
      }

      case 'armor_break': {
        const shake = Math.sin(t * 44.0) * 0.055;
        target.pelvisY = 1.38;
        target.pelvisPitch = 0.34;
        target.pelvisRoll = shake;
        target.torsoPitch = 0.48;
        target.torsoYaw = shake * 2.2;
        target.headPitch = 0.42;
        target.rShX = 0.32;
        target.rShZ = -0.64;
        target.rElX = -0.45;
        target.lShX = 0.38;
        target.lShZ = 0.64;
        target.lElX = -0.45;
        target.lLegX = -0.94;
        target.lKneeX = 1.56;
        target.rLegX = 0.54;
        target.rKneeX = 1.24;
        break;
      }

      case 'core_shatter': {
        target.pelvisY = 1.88;
        target.pelvisPitch = -0.18;
        target.torsoPitch = -0.34;
        target.torsoYaw = 0;
        target.headPitch = -0.48;
        target.rShX = 0.35;
        target.rShZ = -0.92;
        target.rElX = -1.15;
        target.lShX = 0.35;
        target.lShZ = 0.92;
        target.lElX = -1.15;
        target.lLegX = -0.42;
        target.lLegZ = 0.24;
        target.lKneeX = 0.56;
        target.rLegX = 0.38;
        target.rLegZ = -0.24;
        target.rKneeX = 0.52;
        break;
      }

      case 'ko_collapse':
        return sampleFall(rawP, false);

      // ======================================================================
      // v5.5 Ronin — 8 Distinct Iaido & Katana Pose Primitives
      // ======================================================================

      case 'iaido_hilt_check': {
        // Low coiled iaido pommel-check snap toward opponent while blade folds near L-hip saya
        const coil = p < 0.22 ? easeInOutQuad(p / 0.22) : 1;
        const snap =
          p < 0.22
            ? 0
            : p < 0.58
              ? easeOutExpo((p - 0.22) / 0.36)
              : 1 - easeInOutQuad((p - 0.58) / 0.42);

        target.pelvisY = THREE.MathUtils.lerp(1.66, 1.54, snap);
        target.pelvisPitch = THREE.MathUtils.lerp(0.14 * coil, 0.18, snap);
        target.torsoPitch = THREE.MathUtils.lerp(0.18, 0.26, snap);
        target.torsoYaw = THREE.MathUtils.lerp(-0.84 * coil, -0.36, snap);
        target.headPitch = -0.24;

        // Right arm snaps hilt/tsuba check diagonally forward across body
        target.rShX = THREE.MathUtils.lerp(-0.42, -1.24, snap);
        target.rShY = THREE.MathUtils.lerp(0.32, 0.72, snap);
        target.rShZ = THREE.MathUtils.lerp(0.18, -0.22, snap);
        target.rElX = THREE.MathUtils.lerp(-1.92, -0.54, snap);
        target.rElY = THREE.MathUtils.lerp(0.12, 0.65, snap);

        // Left hand clamps firmly on saya mouth at L-hip
        target.lShX = THREE.MathUtils.lerp(-0.36, -0.28, snap);
        target.lShY = -0.58;
        target.lShZ = -0.24;
        target.lElX = -1.68;

        target.lLegX = THREE.MathUtils.lerp(-0.38, -0.58, snap);
        target.lLegZ = 0.22;
        target.lKneeX = THREE.MathUtils.lerp(0.54, 0.72, snap);
        target.lAnkleX = THREE.MathUtils.lerp(-0.24, -0.32, snap);
        target.rLegX = THREE.MathUtils.lerp(0.12, 0.14, snap);
        target.rKneeX = THREE.MathUtils.lerp(0.14, 0.10, snap);
        target.rAnkleX = THREE.MathUtils.lerp(-0.34, -0.42, snap);
        break;
      }

      case 'katana_slash_h': {
        // Wide horizontal ichimonji draw-slash whipping the 2.55m blade across the entire front arc!
        const windup = p < 0.26 ? easeInOutQuad(p / 0.26) : 1;
        const sweep =
          p < 0.26
            ? 0
            : p < 0.68
              ? easeOutExpo((p - 0.26) / 0.38)
              : 1 - easeInOutQuad((p - 0.68) / 0.32) * 0.25;

        target.pelvisY = THREE.MathUtils.lerp(1.58, 1.66, sweep);
        target.pelvisPitch = THREE.MathUtils.lerp(0.16, 0.22, sweep);
        target.pelvisYaw = THREE.MathUtils.lerp(-0.34 * windup, 0.46, sweep);
        target.torsoYaw = THREE.MathUtils.lerp(-0.92 * windup, 1.08, sweep);
        target.torsoPitch = 0.20;
        target.torsoRoll = THREE.MathUtils.lerp(0.14 * windup, -0.14, sweep);

        target.rShX = THREE.MathUtils.lerp(-1.44, -1.52, sweep);
        target.rShY = THREE.MathUtils.lerp(-1.18 * windup, 1.18, sweep);
        target.rShZ = THREE.MathUtils.lerp(-1.08 * windup, 0.44, sweep);
        target.rElX = THREE.MathUtils.lerp(-0.72, -0.12, sweep);
        target.rElY = THREE.MathUtils.lerp(0.45, 1.42, sweep);

        target.lShX = THREE.MathUtils.lerp(-0.62, 0.64, sweep);
        target.lShZ = 0.54;
        target.lElX = -0.82;

        target.lLegX = THREE.MathUtils.lerp(-0.50, -0.64, sweep);
        target.lKneeX = THREE.MathUtils.lerp(0.66, 0.78, sweep);
        target.lAnkleX = THREE.MathUtils.lerp(-0.30, -0.36, sweep);
        target.rLegX = THREE.MathUtils.lerp(0.12, 0.16, sweep);
        target.rKneeX = THREE.MathUtils.lerp(0.12, 0.08, sweep);
        target.rAnkleX = THREE.MathUtils.lerp(-0.38, -0.46, sweep);
        break;
      }

      case 'katana_cleave_v': {
        // Heavy diagonal kesagiri overhead cleave — raised follow-through keeps katana blade cleanly above deck!
        if (p < 0.30) {
          const lift = easeInOutQuad(p / 0.30);
          target.pelvisY = THREE.MathUtils.lerp(1.78, 1.92, lift);
          target.pelvisPitch = THREE.MathUtils.lerp(0.08, -0.12, lift);
          target.torsoPitch = THREE.MathUtils.lerp(0.12, -0.32, lift);
          target.torsoYaw = -0.44 * lift;
          target.headPitch = -0.26 * lift;

          target.rShX = THREE.MathUtils.lerp(-0.68, -2.88, lift);
          target.rShY = -0.24 * lift;
          target.rShZ = -0.26 * lift;
          target.rElX = THREE.MathUtils.lerp(-1.82, -0.26, lift);

          target.lShX = THREE.MathUtils.lerp(-0.94, -2.62, lift);
          target.lShY = -0.32 * lift;
          target.lElX = THREE.MathUtils.lerp(-1.58, -0.44, lift);

          target.lLegX = -0.34;
          target.lKneeX = 0.48;
          target.lAnkleX = -0.14;
          target.rLegX = 0.16;
          target.rKneeX = 0.14;
          target.rAnkleX = -0.18;
        } else {
          const cut = easeOutExpo(Math.min(1, (p - 0.30) / 0.34));
          target.pelvisY = THREE.MathUtils.lerp(1.92, 1.56, cut);
          target.pelvisPitch = THREE.MathUtils.lerp(-0.12, 0.24, cut);
          target.torsoPitch = THREE.MathUtils.lerp(-0.32, 0.30, cut);
          target.torsoYaw = THREE.MathUtils.lerp(-0.44, 0.92, cut);
          target.torsoRoll = -0.16 * cut;
          target.headPitch = -0.32 * cut;

          // Raised diagonal cross-body follow-through (keeps 2.55m blade soaring above floor!)
          target.rShX = THREE.MathUtils.lerp(-2.88, -1.08, cut);
          target.rShY = THREE.MathUtils.lerp(-0.24, 0.96, cut);
          target.rShZ = THREE.MathUtils.lerp(-0.26, 0.26, cut);
          target.rElX = THREE.MathUtils.lerp(-0.26, -0.28, cut);
          target.rElY = 0.52 * cut;

          target.lShX = THREE.MathUtils.lerp(-2.62, 0.56, cut);
          target.lShZ = 0.48 * cut;
          target.lElX = -0.68;

          target.lLegX = THREE.MathUtils.lerp(-0.34, -0.68, cut);
          target.lKneeX = THREE.MathUtils.lerp(0.48, 0.82, cut);
          target.lAnkleX = THREE.MathUtils.lerp(-0.14, -0.38, cut);
          target.rLegX = THREE.MathUtils.lerp(0.16, 0.16, cut);
          target.rKneeX = THREE.MathUtils.lerp(0.14, 0.08, cut);
          target.rAnkleX = THREE.MathUtils.lerp(-0.18, -0.48, cut);
        }
        break;
      }

      case 'iaido_guard': {
        // Single-blade diagonal steel deflection wall across chest, left hand bracing saya at hip
        const recoil = this.localShieldHit * 0.18;
        const vib = this.localShieldHit > 0.05 ? Math.sin(t * 92.0) * 0.04 * this.localShieldHit : 0;
        target.pelvisY = 1.58 - recoil * 0.14;
        target.pelvisPitch = 0.14 - recoil * 0.30;
        target.torsoPitch = 0.14 - recoil * 0.55 + vib;
        target.torsoYaw = -0.48 + vib;
        target.headPitch = -0.08;

        // Right arm raises katana diagonally upright-across front body!
        target.rShX = -1.36 + recoil * 0.42;
        target.rShY = 0.76;
        target.rShZ = -0.36;
        target.rElX = -1.16;
        target.rElY = -0.96;

        target.lShX = -0.46;
        target.lShY = -0.52;
        target.lShZ = -0.26;
        target.lElX = -1.86;

        target.lLegX = -0.52;
        target.lLegZ = 0.24;
        target.lKneeX = 0.68;
        target.lAnkleX = -0.30;
        target.rLegX = 0.12;
        target.rLegZ = -0.24;
        target.rKneeX = 0.12;
        target.rAnkleX = -0.38;
        break;
      }

      case 'iaido_counter': {
        // Instant sideways slip onto saya followed by blistering upward gyaku-kesa flash draw!
        if (p < 0.28) {
          const slip = easeOutExpo(p / 0.28);
          target.pelvisY = THREE.MathUtils.lerp(1.58, 1.38, slip);
          target.pelvisPitch = 0.28 * slip;
          target.torsoPitch = 0.24 * slip;
          target.torsoRoll = 0.46 * slip;
          target.torsoYaw = THREE.MathUtils.lerp(-0.48, -0.92, slip);

          target.rShX = THREE.MathUtils.lerp(-1.36, -0.22, slip);
          target.rShY = THREE.MathUtils.lerp(0.76, -0.82, slip);
          target.rShZ = -0.18;
          target.rElX = -1.68;

          target.lShX = -0.42;
          target.lShY = -0.62;
          target.lElX = -1.78;
          target.lLegX = -0.82;
          target.lKneeX = 1.24;
          target.rLegX = 0.64;
          target.rKneeX = 0.88;
        } else {
          const flash = easeOutExpo(Math.min(1, (p - 0.28) / 0.30));
          target.pelvisY = THREE.MathUtils.lerp(1.38, 1.84, flash);
          target.pelvisPitch = THREE.MathUtils.lerp(0.28, 0.34, flash);
          target.torsoPitch = THREE.MathUtils.lerp(0.24, -0.12, flash);
          target.torsoRoll = THREE.MathUtils.lerp(0.46, -0.22, flash);
          target.torsoYaw = THREE.MathUtils.lerp(-0.92, 1.14, flash);

          target.rShX = THREE.MathUtils.lerp(-0.22, -2.26, flash);
          target.rShY = THREE.MathUtils.lerp(-0.82, 1.08, flash);
          target.rShZ = THREE.MathUtils.lerp(-0.18, 0.34, flash);
          target.rElX = THREE.MathUtils.lerp(-1.68, -0.04, flash);
          target.rElY = 0.96 * flash;

          target.lShX = 0.68 * flash;
          target.lShZ = 0.56;
          target.lElX = -0.52;

          target.lLegX = -0.68;
          target.lKneeX = 0.86;
          target.rLegX = 0.78;
          target.rKneeX = 0.20;
        }
        break;
      }

      case 'katana_whirl_slash': {
        // 360° spinning airborne cyclone slash with 2.55m blade extended rigidly horizontal!
        if (p < 0.14) {
          const k = easeInOutQuad(p / 0.14);
          target.pelvisY = THREE.MathUtils.lerp(1.80, 1.48, k);
          target.pelvisYaw = -0.52 * k;
          target.torsoYaw = -0.62 * k;
          target.rShX = -1.32;
          target.rShZ = -0.78 * k;
          target.rElX = -0.84;
          target.lLegX = -0.64 * k;
          target.lKneeX = 1.08 * k;
          target.rLegX = 0.44 * k;
          target.rKneeX = 0.94 * k;
        } else if (p < 0.84) {
          const spinT = (p - 0.14) / 0.70;
          const peak = Math.sin(spinT * Math.PI);
          target.pelvisYaw = THREE.MathUtils.lerp(-0.52, Math.PI * 2, easeInOutQuad(spinT));
          target.pelvisY = 1.96 + peak * 0.28;
          target.pelvisPitch = 0.18 * peak;
          target.pelvisRoll = -0.22 * peak;
          target.torsoYaw = 0.56 * peak;

          // Katana rigidly horizontal sweeping like a giant cyclone helicopter blade!
          target.rShX = -1.52;
          target.rShY = 0.26 * peak;
          target.rShZ = THREE.MathUtils.lerp(-1.18, -0.22, peak);
          target.rElX = -0.06;
          target.rElY = 1.48;

          target.lShX = -0.74;
          target.lShY = -0.42;
          target.lShZ = -0.18;
          target.lElX = -1.98;

          target.lLegX = -0.58 * peak;
          target.lKneeX = 1.46 * peak;
          target.rLegX = 0.34 * peak;
          target.rKneeX = 1.18 * peak;
        } else {
          const landT = easeOutExpo((p - 0.84) / 0.16);
          target.pelvisYaw = Math.PI * 2;
          target.pelvisY = THREE.MathUtils.lerp(1.56, 1.82, landT);
          target.lKneeX = THREE.MathUtils.lerp(0.94, 0.48, landT);
          target.rKneeX = THREE.MathUtils.lerp(0.84, 0.36, landT);
        }
        break;
      }

      case 'katana_meteor_cleave': {
        // Soaring high-arc two-handed skyfall vertical cleave into deep samurai kneeling slam!
        if (p < 0.45) {
          const rise = easeInOutQuad(p / 0.45);
          target.pelvisY = 1.92 + Math.sin(rise * Math.PI * 0.5) * 0.28;
          target.pelvisPitch = THREE.MathUtils.lerp(0.16, -0.34, rise);
          target.torsoPitch = THREE.MathUtils.lerp(0.10, -0.46, rise);
          target.torsoYaw = 0;

          target.rShX = THREE.MathUtils.lerp(-0.82, -2.98, rise);
          target.rShZ = THREE.MathUtils.lerp(0.12, 0.08, rise);
          target.rElX = THREE.MathUtils.lerp(-1.55, -0.12, rise);

          target.lShX = THREE.MathUtils.lerp(-0.92, -2.76, rise);
          target.lShZ = -0.16 * rise;
          target.lElX = THREE.MathUtils.lerp(-1.45, -0.34, rise);

          target.lLegX = -0.84 * rise;
          target.lKneeX = 1.56 * rise;
          target.rLegX = -0.46 * rise;
          target.rKneeX = 1.32 * rise;
        } else if (p < 0.76) {
          const slam = easeOutExpo((p - 0.45) / 0.31);
          target.pelvisY = THREE.MathUtils.lerp(2.18, 1.24, slam);
          target.pelvisPitch = THREE.MathUtils.lerp(-0.34, 0.62, slam);
          target.torsoPitch = THREE.MathUtils.lerp(-0.46, 0.64, slam);
          target.headPitch = -0.46 * slam;

          target.rShX = THREE.MathUtils.lerp(-2.98, -0.82, slam);
          target.rElX = -0.14;
          target.rElY = 0;

          target.lShX = THREE.MathUtils.lerp(-2.76, -0.58, slam);
          target.lElX = THREE.MathUtils.lerp(-0.34, -0.46, slam);

          target.lLegX = THREE.MathUtils.lerp(-0.84, -1.16, slam);
          target.lKneeX = THREE.MathUtils.lerp(1.56, 1.78, slam);
          target.rLegX = THREE.MathUtils.lerp(-0.46, 0.66, slam);
          target.rKneeX = THREE.MathUtils.lerp(1.32, 1.44, slam);
        } else {
          const rec = easeInOutQuad((p - 0.76) / 0.24);
          target.pelvisY = THREE.MathUtils.lerp(1.24, 1.82, rec);
          target.pelvisPitch = THREE.MathUtils.lerp(0.62, 0.08, rec);
          target.torsoPitch = THREE.MathUtils.lerp(0.64, 0.12, rec);
          target.rShX = THREE.MathUtils.lerp(-0.30, -0.68, rec);
          target.rElX = THREE.MathUtils.lerp(-0.02, -1.88, rec);
          target.lShX = THREE.MathUtils.lerp(-0.58, -0.94, rec);
          target.lElX = THREE.MathUtils.lerp(-0.46, -1.58, rec);
          target.lLegX = THREE.MathUtils.lerp(-1.16, -0.32, rec);
          target.lKneeX = THREE.MathUtils.lerp(1.78, 0.48, rec);
          target.rLegX = THREE.MathUtils.lerp(0.66, 0.16, rec);
          target.rKneeX = THREE.MathUtils.lerp(1.44, 0.16, rec);
        }
        break;
      }

      case 'iaido_moon_ult': {
        // Iconic cinematic crescent-moon draw: razor-low coil -> massive 210° full-horizon sweep -> ice-cold zanshin!
        if (p < 0.18) {
          const c = easeInOutQuad(p / 0.18);
          target.pelvisY = THREE.MathUtils.lerp(1.72, 1.30, c);
          target.pelvisPitch = THREE.MathUtils.lerp(0.14, 0.42, c);
          target.torsoPitch = 0.28 * c;
          target.torsoYaw = THREE.MathUtils.lerp(-0.38, -1.18, c);
          target.headPitch = -0.34;
          target.rShX = THREE.MathUtils.lerp(-0.68, -0.36, c);
          target.rShY = -0.84 * c;
          target.rElX = -1.68;
          target.lShX = -0.44;
          target.lShY = -0.68;
          target.lElX = -1.72;
          target.lLegX = -0.92 * c;
          target.lKneeX = 1.44 * c;
          target.rLegX = 0.68 * c;
          target.rKneeX = 0.96 * c;
        } else if (p < 0.56) {
          const arc = easeOutExpo((p - 0.18) / 0.34);
          target.pelvisY = THREE.MathUtils.lerp(1.30, 1.62, arc);
          target.pelvisPitch = THREE.MathUtils.lerp(0.42, 0.50, arc);
          target.pelvisYaw = THREE.MathUtils.lerp(-0.24, 0.58, arc);
          target.torsoPitch = 0.18;
          target.torsoYaw = THREE.MathUtils.lerp(-1.18, 1.36, arc);
          target.torsoRoll = -0.18 * arc;
          target.headPitch = -0.48;

          target.rShX = THREE.MathUtils.lerp(-0.36, -1.62, arc);
          target.rShY = THREE.MathUtils.lerp(-0.84, 1.24, arc);
          target.rShZ = THREE.MathUtils.lerp(-0.24, 0.42, arc);
          target.rElX = THREE.MathUtils.lerp(-1.68, -0.02, arc);
          target.rElY = 1.45 * arc;

          target.lShX = 0.88 * arc;
          target.lShZ = 0.58;
          target.lElX = -0.46;

          target.lLegX = -0.84;
          target.lKneeX = 1.02;
          target.rLegX = 0.92;
          target.rKneeX = 0.16;
          target.rAnkleX = 0.42;
        } else {
          // Cold zanshin follow-through holding extended crescent silhouette
          const z = easeInOutQuad((p - 0.56) / 0.44);
          target.pelvisY = THREE.MathUtils.lerp(1.62, 1.76, z);
          target.pelvisPitch = THREE.MathUtils.lerp(0.50, 0.14, z);
          target.pelvisYaw = THREE.MathUtils.lerp(0.58, 0.36, z);
          target.torsoYaw = THREE.MathUtils.lerp(1.36, 0.88, z);
          target.torsoPitch = THREE.MathUtils.lerp(0.18, 0.08, z);
          target.rShX = -1.48;
          target.rShY = 1.12;
          target.rShZ = 0.48;
          target.rElX = -0.08;
          target.rElY = 1.38;
          target.lShX = -0.34;
          target.lShY = -0.46;
          target.lElX = -1.68;
          target.lLegX = -0.58;
          target.lKneeX = 0.72;
          target.rLegX = 0.56;
          target.rKneeX = 0.24;
        }
        break;
      }

      // ======================================================================
      // v5.5 Titan — 7 Distinct Pile-Bunker & Blast-Shield Pose Primitives
      // ======================================================================

      case 'piston_hammer': {
        // Heavy piston recoil cocking right pile-bunker behind ribs -> ramrod hydraulic spike detonation!
        const wind = p < 0.26 ? easeInOutQuad(p / 0.26) : 1;
        const drive =
          p < 0.26
            ? 0
            : p < 0.68
              ? easeOutExpo((p - 0.26) / 0.34)
              : 1 - easeInOutQuad((p - 0.68) / 0.32) * 0.45;

        target.pelvisY = THREE.MathUtils.lerp(1.74 - 0.16 * wind, 1.62, drive);
        target.pelvisPitch = THREE.MathUtils.lerp(0.14, 0.18, drive);
        target.torsoPitch = THREE.MathUtils.lerp(0.18, 0.26, drive);
        target.torsoYaw = THREE.MathUtils.lerp(-0.76 * wind, 0.78, drive);
        target.headPitch = -0.22;

        target.rShX = THREE.MathUtils.lerp(0.76 * wind, -1.58, drive);
        target.rShY = THREE.MathUtils.lerp(-0.34 * wind, 0.22, drive);
        target.rShZ = -0.14;
        target.rElX = THREE.MathUtils.lerp(-1.48, -0.02, drive);
        target.rElY = 0.32 * drive;

        // Left curved blast shield guards left flank
        target.lShX = -1.14;
        target.lShY = -0.46;
        target.lShZ = -0.22;
        target.lElX = -1.68;

        target.lLegX = -0.58;
        target.lLegZ = 0.28;
        target.lKneeX = 0.72;
        target.lAnkleX = -0.32;
        target.rLegX = 0.14;
        target.rLegZ = -0.28;
        target.rKneeX = 0.10;
        target.rAnkleX = -0.42;
        break;
      }

      case 'heavy_sweep': {
        // Massive bulldozer sweep using the LEFT 1.55×1.90m curved blast shield-ram!
        const wind = p < 0.26 ? easeInOutQuad(p / 0.26) : 1;
        const sweep =
          p < 0.26
            ? 0
            : p < 0.70
              ? easeOutExpo((p - 0.26) / 0.38)
              : 1 - easeInOutQuad((p - 0.70) / 0.30) * 0.35;

        target.pelvisY = THREE.MathUtils.lerp(1.68, 1.56, sweep);
        target.pelvisPitch = 0.18;
        target.pelvisYaw = THREE.MathUtils.lerp(0.32 * wind, -0.42, sweep);
        target.torsoYaw = THREE.MathUtils.lerp(0.78 * wind, -1.04, sweep);
        target.torsoPitch = 0.22;
        target.torsoRoll = THREE.MathUtils.lerp(-0.14 * wind, 0.18, sweep);

        // Left arm rips curved blast shield horizontally from far left to far right across chest
        target.lShX = THREE.MathUtils.lerp(-1.18, -1.56, sweep);
        target.lShY = THREE.MathUtils.lerp(0.96 * wind, -1.16, sweep);
        target.lShZ = THREE.MathUtils.lerp(0.68 * wind, -0.34, sweep);
        target.lElX = THREE.MathUtils.lerp(-1.18, -0.82, sweep);
        target.lElY = -0.88 * sweep;

        // Right pile-bunker stays tucked low trailing momentum
        target.rShX = THREE.MathUtils.lerp(-0.56, 0.56, sweep);
        target.rShZ = -0.36;
        target.rElX = -1.32;

        target.lLegX = -0.58;
        target.lLegZ = 0.30;
        target.lKneeX = 0.72;
        target.lAnkleX = -0.32;
        target.rLegX = 0.14;
        target.rLegZ = -0.30;
        target.rKneeX = 0.10;
        target.rAnkleX = -0.42;
        break;
      }

      case 'twin_smash': {
        // v5.5 Grounded crushing heavy slam squat — BOTH tread-boots planted solidly on the tarmac!
        if (p < 0.34) {
          const hoist = easeInOutQuad(p / 0.34);
          target.pelvisY = THREE.MathUtils.lerp(1.76, 1.88, hoist);
          target.pelvisPitch = THREE.MathUtils.lerp(0.08, -0.06, hoist);
          target.torsoPitch = -0.32 * hoist;
          target.torsoYaw = 0;

          target.rShX = THREE.MathUtils.lerp(-0.68, -2.66, hoist);
          target.rShZ = -0.46 * hoist;
          target.rElX = THREE.MathUtils.lerp(-1.80, -0.42, hoist);

          target.lShX = THREE.MathUtils.lerp(-0.92, -2.58, hoist);
          target.lShZ = 0.46 * hoist;
          target.lElX = THREE.MathUtils.lerp(-1.58, -0.42, hoist);

          target.lLegX = -0.34;
          target.lLegZ = 0.28;
          target.lKneeX = 0.48;
          target.lAnkleX = -0.08;
          target.rLegX = 0.10;
          target.rLegZ = -0.28;
          target.rKneeX = 0.14;
          target.rAnkleX = -0.18;
        } else {
          const smash = easeOutExpo(Math.min(1, (p - 0.34) / 0.34));
          target.pelvisY = THREE.MathUtils.lerp(1.88, 1.48, smash);
          target.pelvisPitch = THREE.MathUtils.lerp(-0.06, 0.24, smash);
          target.torsoPitch = THREE.MathUtils.lerp(-0.32, 0.52, smash);
          target.headPitch = -0.38 * smash;

          target.rShX = THREE.MathUtils.lerp(-2.66, -0.82, smash);
          target.rShZ = THREE.MathUtils.lerp(-0.46, 0.26, smash);
          target.rElX = THREE.MathUtils.lerp(-0.42, -0.28, smash);

          target.lShX = THREE.MathUtils.lerp(-2.58, -0.86, smash);
          target.lShZ = THREE.MathUtils.lerp(0.46, -0.26, smash);
          target.lElX = THREE.MathUtils.lerp(-0.42, -0.28, smash);

          // Wide grounded sumo squat (delta <= 0.04m between heavy tread-boots!)
          target.lLegX = THREE.MathUtils.lerp(-0.34, -0.68, smash);
          target.lLegZ = 0.32;
          target.lKneeX = THREE.MathUtils.lerp(0.48, 0.82, smash);
          target.lAnkleX = THREE.MathUtils.lerp(-0.08, -0.38, smash);
          target.rLegX = THREE.MathUtils.lerp(0.10, 0.16, smash);
          target.rLegZ = -0.32;
          target.rKneeX = THREE.MathUtils.lerp(0.14, 0.08, smash);
          target.rAnkleX = THREE.MathUtils.lerp(-0.18, -0.48, smash);
        }
        break;
      }

      case 'fortress_brace': {
        // Immovable fortress wall: wide tread-boots rooted deep, left blast shield-ram locked dead-center!
        const hitRec = this.localShieldHit * 0.14;
        const vib = this.localShieldHit > 0.05 ? Math.sin(t * 70.0) * 0.03 * this.localShieldHit : 0;

        target.pelvisY = 1.48 - hitRec * 0.10;
        target.pelvisPitch = 0.18 - hitRec * 0.28;
        target.torsoPitch = 0.22 - hitRec * 0.45 + vib;
        target.torsoYaw = -0.56;
        target.headPitch = -0.06;

        // Left curved shield wall rotated dead-front forming steel bunker barrier
        target.lShX = -1.48 + hitRec * 0.34;
        target.lShY = -0.84;
        target.lShZ = -0.18;
        target.lElX = -1.42;
        target.lElY = -0.92;

        // Right pile-bunker arm cocked behind fortress wall ready to counter-detonate
        target.rShX = -0.32;
        target.rShY = 0.18;
        target.rShZ = -0.22;
        target.rElX = -1.92;

        target.lLegX = -0.58;
        target.lLegZ = 0.34;
        target.lKneeX = 0.72;
        target.lAnkleX = -0.32;
        target.rLegX = 0.14;
        target.rLegZ = -0.34;
        target.rKneeX = 0.10;
        target.rAnkleX = -0.42;
        break;
      }

      case 'bunker_counter': {
        // Heavy shield-ram check deflection -> point-blank right-arm pile-bunker execution detonation!
        if (p < 0.30) {
          const check = easeOutExpo(p / 0.30);
          target.pelvisY = 1.46;
          target.pelvisPitch = 0.24;
          target.torsoYaw = THREE.MathUtils.lerp(-0.56, -0.88, check);
          target.torsoRoll = 0.18 * check;
          target.lShX = -1.44;
          target.lShY = -0.96;
          target.lElX = -1.24;
          target.rShX = 0.72 * check;
          target.rElX = -1.52;
          target.lLegX = -0.72;
          target.lLegZ = 0.32;
          target.lKneeX = 1.12;
          target.rLegX = 0.62;
          target.rLegZ = -0.32;
          target.rKneeX = 0.92;
        } else {
          const blast = easeOutExpo(Math.min(1, (p - 0.30) / 0.32));
          target.pelvisY = THREE.MathUtils.lerp(1.46, 1.66, blast);
          target.pelvisPitch = 0.36;
          target.torsoYaw = THREE.MathUtils.lerp(-0.88, 1.02, blast);
          target.torsoPitch = 0.26;
          target.rShX = THREE.MathUtils.lerp(0.72, -1.56, blast);
          target.rShY = 0.22 * blast;
          target.rElX = THREE.MathUtils.lerp(-1.52, -0.02, blast);
          target.lShX = 0.36 * blast;
          target.lShZ = 0.44;
          target.lElX = -1.16;
          target.lLegX = -0.74;
          target.lKneeX = 0.94;
          target.rLegX = 0.78;
          target.rKneeX = 0.22;
        }
        break;
      }

      case 'bunker_quake_slam': {
        // Rocket-assisted leap raising pile-bunker dead skyward -> seismic vertical pile-driver plunge!
        if (p < 0.42) {
          const rise = easeInOutQuad(p / 0.42);
          target.pelvisY = 1.88 + Math.sin(rise * Math.PI * 0.5) * 0.26;
          target.pelvisPitch = THREE.MathUtils.lerp(0.18, -0.24, rise);
          target.torsoPitch = THREE.MathUtils.lerp(0.12, -0.34, rise);
          target.torsoYaw = -0.28 * rise;

          target.rShX = THREE.MathUtils.lerp(-0.68, -2.92, rise);
          target.rElX = THREE.MathUtils.lerp(-1.72, -0.10, rise);

          target.lShX = THREE.MathUtils.lerp(-0.92, -1.94, rise);
          target.lShY = -0.52 * rise;
          target.lElX = -1.28;

          target.lLegX = -0.82 * rise;
          target.lKneeX = 1.48 * rise;
          target.rLegX = -0.44 * rise;
          target.rKneeX = 1.24 * rise;
        } else if (p < 0.74) {
          const plunge = easeOutExpo((p - 0.42) / 0.30);
          target.pelvisY = THREE.MathUtils.lerp(2.14, 1.16, plunge);
          target.pelvisPitch = THREE.MathUtils.lerp(-0.24, 0.58, plunge);
          target.torsoPitch = THREE.MathUtils.lerp(-0.34, 0.64, plunge);
          target.torsoYaw = 0.22 * plunge;
          target.headPitch = -0.48 * plunge;

          // Pile-bunker drives dead vertically straight INTO the tarmac!
          target.rShX = THREE.MathUtils.lerp(-2.92, -0.26, plunge);
          target.rElX = -0.02;
          target.lShX = THREE.MathUtils.lerp(-1.94, -0.78, plunge);
          target.lShZ = 0.32;
          target.lElX = -1.32;

          target.lLegX = THREE.MathUtils.lerp(-0.82, -1.14, plunge);
          target.lLegZ = 0.32;
          target.lKneeX = THREE.MathUtils.lerp(1.48, 1.82, plunge);
          target.rLegX = THREE.MathUtils.lerp(-0.44, 0.56, plunge);
          target.rLegZ = -0.32;
          target.rKneeX = THREE.MathUtils.lerp(1.24, 1.46, plunge);
        } else {
          const rec = easeInOutQuad((p - 0.74) / 0.26);
          target.pelvisY = THREE.MathUtils.lerp(1.16, 1.76, rec);
          target.pelvisPitch = THREE.MathUtils.lerp(0.58, 0.12, rec);
          target.torsoPitch = THREE.MathUtils.lerp(0.64, 0.16, rec);
          target.rShX = THREE.MathUtils.lerp(-0.26, -0.68, rec);
          target.rElX = THREE.MathUtils.lerp(-0.02, -1.82, rec);
          target.lShX = THREE.MathUtils.lerp(-0.78, -0.94, rec);
          target.lKneeX = THREE.MathUtils.lerp(1.82, 0.62, rec);
          target.rKneeX = THREE.MathUtils.lerp(1.46, 0.34, rec);
        }
        break;
      }

      case 'pile_cataclysm_ult': {
        // Ultimate furnace bulldozer charge -> full-body skewering pile-bunker lance -> explosive skyward wrench!
        if (p < 0.18) {
          const c = easeInOutQuad(p / 0.18);
          target.pelvisY = THREE.MathUtils.lerp(1.72, 1.38, c);
          target.pelvisPitch = 0.38 * c;
          target.torsoPitch = 0.26 * c;
          target.torsoYaw = -0.96 * c;
          target.rShX = 0.88 * c;
          target.rElX = -1.48;
          target.lShX = -1.42;
          target.lShY = -0.84;
          target.lElX = -1.46;
          target.lLegX = -0.88 * c;
          target.lLegZ = 0.32;
          target.lKneeX = 1.34 * c;
          target.rLegX = 0.72 * c;
          target.rLegZ = -0.32;
          target.rKneeX = 0.88 * c;
        } else if (p < 0.60) {
          const thrust = easeOutExpo((p - 0.18) / 0.30);
          target.pelvisY = THREE.MathUtils.lerp(1.38, 1.56, thrust);
          target.pelvisPitch = 0.56;
          target.torsoPitch = 0.24;
          target.torsoYaw = THREE.MathUtils.lerp(-0.96, 1.08, thrust);
          target.headPitch = -0.52;

          // Ramrod-straight skewering bunker lance driving +0.72m molten spike forward!
          target.rShX = THREE.MathUtils.lerp(0.88, -1.62, thrust);
          target.rShY = 0.20 * thrust;
          target.rElX = THREE.MathUtils.lerp(-1.48, -0.02, thrust);
          target.lShX = 0.68 * thrust;
          target.lShZ = 0.52;
          target.lElX = -1.04;

          target.lLegX = -0.90;
          target.lLegZ = 0.30;
          target.lKneeX = 1.06;
          target.rLegX = 0.94;
          target.rLegZ = -0.30;
          target.rKneeX = 0.18;
          target.rAnkleX = 0.38;
        } else {
          // Explosive upward wrench recoil blasting spike skyward!
          const w = easeOutExpo((p - 0.60) / 0.40);
          target.pelvisY = THREE.MathUtils.lerp(1.56, 1.88, w);
          target.pelvisPitch = THREE.MathUtils.lerp(0.56, -0.18, w);
          target.torsoPitch = THREE.MathUtils.lerp(0.24, -0.28, w);
          target.torsoYaw = THREE.MathUtils.lerp(1.08, 0.42, w);
          target.rShX = THREE.MathUtils.lerp(-1.62, -2.56, w);
          target.rElX = -0.18;
          target.lShX = -0.84;
          target.lElX = -1.42;
          target.lLegX = -0.48;
          target.lKneeX = 0.68;
          target.rLegX = 0.42;
          target.rKneeX = 0.28;
        }
        break;
      }

      // ======================================================================
      // v5.5 Phantom — 7 Distinct Twin Reverse-Grip Falchion Pose Primitives
      // ======================================================================

      case 'twin_cross_slash': {
        // Lightning X-scissor draw whipping both 2.15m reverse-grip blades crossed across chest!
        const coil = p < 0.22 ? easeInOutQuad(p / 0.22) : 1;
        const cut =
          p < 0.22
            ? 0
            : p < 0.64
              ? easeOutExpo((p - 0.22) / 0.32)
              : 1 - easeInOutQuad((p - 0.64) / 0.36);

        target.pelvisY = THREE.MathUtils.lerp(1.80, 1.66, cut);
        target.pelvisPitch = THREE.MathUtils.lerp(0.16, 0.34, cut);
        target.torsoPitch = THREE.MathUtils.lerp(0.14, 0.26, cut);
        target.torsoYaw = -0.12 * cut;
        target.headPitch = -0.28;

        target.rShX = THREE.MathUtils.lerp(-1.14, -1.54, cut);
        target.rShY = THREE.MathUtils.lerp(-0.96 * coil, 0.92, cut);
        target.rShZ = THREE.MathUtils.lerp(-0.92 * coil, 0.34, cut);
        target.rElX = THREE.MathUtils.lerp(-1.12, -0.76, cut);
        target.rElY = 0.88 * cut;

        target.lShX = THREE.MathUtils.lerp(-1.14, -1.54, cut);
        target.lShY = THREE.MathUtils.lerp(0.96 * coil, -0.92, cut);
        target.lShZ = THREE.MathUtils.lerp(0.92 * coil, -0.34, cut);
        target.lElX = THREE.MathUtils.lerp(-1.12, -0.76, cut);
        target.lElY = -0.88 * cut;

        target.lLegX = THREE.MathUtils.lerp(-0.34, -0.64, cut);
        target.lKneeX = THREE.MathUtils.lerp(0.48, 0.78, cut);
        target.lAnkleX = THREE.MathUtils.lerp(-0.22, -0.36, cut);
        target.rLegX = THREE.MathUtils.lerp(0.12, 0.16, cut);
        target.rKneeX = THREE.MathUtils.lerp(0.14, 0.08, cut);
        target.rAnkleX = THREE.MathUtils.lerp(-0.34, -0.46, cut);
        break;
      }

      case 'spin_blade_flurry': {
        // Multi-hit helical alternating dual-blade whip flurry with agile twisting hips!
        const osc = Math.sin(p * Math.PI * 3.0);
        const env = Math.sin(p * Math.PI);
        target.pelvisY = 1.72 + Math.abs(osc) * 0.08;
        target.pelvisPitch = 0.22;
        target.pelvisYaw = osc * 0.48;
        target.torsoYaw = osc * 0.92;
        target.torsoPitch = 0.22;
        target.torsoRoll = -osc * 0.22;

        target.rShX = -1.48 - osc * 0.42;
        target.rShY = osc * 0.96;
        target.rShZ = -0.36 + osc * 0.44;
        target.rElX = -0.28 - Math.max(0, -osc) * 0.72;
        target.rElY = 0.96 * env;

        target.lShX = -1.48 + osc * 0.42;
        target.lShY = osc * 0.96;
        target.lShZ = 0.36 + osc * 0.44;
        target.lElX = -0.28 - Math.max(0, osc) * 0.72;
        target.lElY = -0.96 * env;

        target.lLegX = -0.64;
        target.lKneeX = 0.78;
        target.lAnkleX = -0.36;
        target.rLegX = 0.16;
        target.rKneeX = 0.08;
        target.rAnkleX = -0.46;
        break;
      }

      case 'mist_evade_guard': {
        // Sleek evasive lean-back twin-blade X-parry lattice across chest & throat!
        const recoil = this.localShieldHit * 0.16;
        target.pelvisY = 1.54 - recoil * 0.10;
        target.pelvisPitch = -0.06;
        target.torsoPitch = -0.18 - recoil * 0.34;
        target.torsoRoll = -0.34;
        target.torsoYaw = -0.68;
        target.headPitch = 0.18;
        target.headRoll = 0.24;

        target.rShX = -1.42 + recoil * 0.28;
        target.rShY = 0.64;
        target.rShZ = 0.22;
        target.rElX = -1.48;
        target.rElY = 0.68;

        target.lShX = -1.12 + recoil * 0.28;
        target.lShY = -0.62;
        target.lShZ = -0.22;
        target.lElX = -1.62;
        target.lElY = -0.68;

        target.lLegX = -0.42;
        target.lLegZ = 0.26;
        target.lKneeX = 0.78;
        target.lAnkleX = -0.30;
        target.rLegX = 0.34;
        target.rLegZ = -0.26;
        target.rKneeX = 0.14;
        target.rAnkleX = -0.42;
        break;
      }

      case 'mirage_counter': {
        // Tight tucked phantom duck -> explosive snap-wide inverted V-scissor execution!
        if (p < 0.26) {
          const duck = easeOutExpo(p / 0.26);
          target.pelvisY = THREE.MathUtils.lerp(1.68, 1.38, duck);
          target.pelvisPitch = 0.36 * duck;
          target.torsoPitch = 0.30 * duck;
          target.torsoYaw = 0;
          target.rShX = -1.12;
          target.rShY = 0.92 * duck;
          target.rElX = -1.56;
          target.lShX = -1.12;
          target.lShY = -0.92 * duck;
          target.lElX = -1.56;
          target.lLegX = -0.92 * duck;
          target.lKneeX = 1.44 * duck;
          target.rLegX = 0.72 * duck;
          target.rKneeX = 1.02 * duck;
        } else {
          const rip = easeOutExpo(Math.min(1, (p - 0.26) / 0.32));
          target.pelvisY = THREE.MathUtils.lerp(1.38, 1.88, rip);
          target.pelvisPitch = THREE.MathUtils.lerp(0.36, -0.06, rip);
          target.torsoPitch = THREE.MathUtils.lerp(0.30, -0.22, rip);
          target.headPitch = 0.14;

          // Both 2.15m blades rip wide outward simultaneously like colossal mirage shears!
          target.rShX = -1.54;
          target.rShY = THREE.MathUtils.lerp(0.92, -1.04, rip);
          target.rShZ = THREE.MathUtils.lerp(0.24, -0.92, rip);
          target.rElX = THREE.MathUtils.lerp(-1.56, -0.06, rip);
          target.rElY = 1.24 * rip;

          target.lShX = -1.54;
          target.lShY = THREE.MathUtils.lerp(-0.92, 1.04, rip);
          target.lShZ = THREE.MathUtils.lerp(-0.24, 0.92, rip);
          target.lElX = THREE.MathUtils.lerp(-1.56, -0.06, rip);
          target.lElY = -1.24 * rip;

          target.lLegX = -0.58;
          target.lKneeX = 0.76;
          target.rLegX = 0.68;
          target.rKneeX = 0.18;
        }
        break;
      }

      case 'twin_scissor_spin': {
        // 360° high-velocity corkscrew shuriken spin with BOTH 2.15m twin blades spread rigidly outboard!
        if (p < 0.12) {
          const k = easeInOutQuad(p / 0.12);
          target.pelvisY = THREE.MathUtils.lerp(1.80, 1.48, k);
          target.pelvisYaw = -0.52 * k;
          target.lLegX = -0.68 * k;
          target.lKneeX = 1.12 * k;
          target.rLegX = 0.48 * k;
          target.rKneeX = 0.96 * k;
        } else if (p < 0.85) {
          const spinT = (p - 0.12) / 0.73;
          const peak = Math.sin(spinT * Math.PI);
          target.pelvisYaw = THREE.MathUtils.lerp(-0.52, Math.PI * 2, easeInOutQuad(spinT));
          target.pelvisY = 1.98 + peak * 0.34;
          target.pelvisPitch = 0.36 * peak;
          target.torsoPitch = 0.18 * peak;

          // Both arms swept strictly outward ±110° turning Phantom into a giant spinning twin-blade disk!
          target.rShX = -1.36;
          target.rShZ = -1.28;
          target.rElX = -0.18;
          target.rElY = 0.92;

          target.lShX = -1.36;
          target.lShZ = 1.28;
          target.lElX = -0.18;
          target.lElY = -0.92;

          target.lLegX = -0.78 * peak;
          target.lKneeX = 1.62 * peak;
          target.rLegX = 0.56 * peak;
          target.rKneeX = 1.18 * peak;
        } else {
          const landT = easeOutExpo((p - 0.85) / 0.15);
          target.pelvisYaw = Math.PI * 2;
          target.pelvisY = THREE.MathUtils.lerp(1.56, 1.82, landT);
          target.lKneeX = THREE.MathUtils.lerp(0.96, 0.48, landT);
          target.rKneeX = THREE.MathUtils.lerp(0.84, 0.32, landT);
        }
        break;
      }

      case 'phase_dive_xcut': {
        // High backflip apex -> peregrine aerodynamic dart dive converging X-cut -> superhero 3-point flare landing!
        if (p < 0.38) {
          const rise = easeInOutQuad(p / 0.38);
          target.pelvisY = 1.96 + Math.sin(rise * Math.PI * 0.5) * 0.30;
          target.pelvisPitch = -0.46 * rise;
          target.torsoPitch = -0.42 * rise;

          target.rShX = THREE.MathUtils.lerp(-0.82, -2.54, rise);
          target.rShY = 0.56 * rise;
          target.rElX = -0.68;

          target.lShX = THREE.MathUtils.lerp(-0.82, -2.54, rise);
          target.lShY = -0.56 * rise;
          target.lElX = -0.68;

          target.lLegX = -0.88 * rise;
          target.lKneeX = 1.64 * rise;
          target.rLegX = -0.58 * rise;
          target.rKneeX = 1.42 * rise;
        } else if (p < 0.72) {
          const dive = easeOutExpo((p - 0.38) / 0.32);
          target.pelvisY = THREE.MathUtils.lerp(2.22, 1.24, dive);
          target.pelvisPitch = THREE.MathUtils.lerp(-0.46, 0.90, dive);
          target.torsoPitch = THREE.MathUtils.lerp(-0.42, 0.32, dive);
          target.headPitch = -0.78 * dive;

          target.rShX = THREE.MathUtils.lerp(-2.54, -1.28, dive);
          target.rShY = 0.68;
          target.rElX = -0.14;
          target.rElY = 0.85;

          target.lShX = THREE.MathUtils.lerp(-2.54, -1.28, dive);
          target.lShY = -0.68;
          target.lElX = -0.14;
          target.lElY = -0.85;

          target.lLegX = 0.52 * dive;
          target.lKneeX = 0.32;
          target.rLegX = 0.66 * dive;
          target.rKneeX = 0.24;
        } else {
          const flare = easeOutExpo((p - 0.72) / 0.28);
          target.pelvisY = THREE.MathUtils.lerp(1.24, 1.64, flare);
          target.pelvisPitch = THREE.MathUtils.lerp(0.90, 0.22, flare);
          target.torsoPitch = 0.24;
          target.rShX = -0.46;
          target.rShZ = -1.04 * flare;
          target.rElX = -0.32;
          target.lShX = -0.46;
          target.lShZ = 1.04 * flare;
          target.lElX = -0.32;
          target.lLegX = -0.88;
          target.lKneeX = 1.38;
          target.rLegX = 0.68;
          target.rKneeX = 0.72;
        }
        break;
      }

      case 'zero_blitz_ult': {
        // Supersonic torpedo coil -> Mach-slash twin-horizon pass-through -> ice-cold zanshin finish!
        if (p < 0.16) {
          const c = easeInOutQuad(p / 0.16);
          target.pelvisY = THREE.MathUtils.lerp(1.76, 1.28, c);
          target.pelvisPitch = 0.74 * c;
          target.torsoPitch = 0.26 * c;
          target.headPitch = -0.78 * c;
          // Both blades swept sleekly rearward like fighter-jet leading edges!
          target.rShX = 0.96 * c;
          target.rShZ = -0.58 * c;
          target.rElX = -0.22;
          target.lShX = 0.96 * c;
          target.lShZ = 0.58 * c;
          target.lElX = -0.22;
          target.lLegX = -0.96 * c;
          target.lKneeX = 1.48 * c;
          target.rLegX = 0.78 * c;
          target.rKneeX = 0.92 * c;
        } else if (p < 0.56) {
          const blitz = easeOutExpo((p - 0.16) / 0.30);
          target.pelvisY = THREE.MathUtils.lerp(1.28, 1.66, blitz);
          target.pelvisPitch = THREE.MathUtils.lerp(0.74, 0.42, blitz);
          target.torsoPitch = 0.18;
          target.torsoYaw = THREE.MathUtils.lerp(-0.48, 1.24, blitz);
          target.headPitch = -0.44;

          target.rShX = THREE.MathUtils.lerp(0.96, -1.64, blitz);
          target.rShY = THREE.MathUtils.lerp(-0.24, 1.08, blitz);
          target.rShZ = THREE.MathUtils.lerp(-0.58, 0.38, blitz);
          target.rElX = -0.06;
          target.rElY = 1.28;

          target.lShX = THREE.MathUtils.lerp(0.96, -1.32, blitz);
          target.lShY = THREE.MathUtils.lerp(0.24, -1.12, blitz);
          target.lShZ = THREE.MathUtils.lerp(0.58, -0.44, blitz);
          target.lElX = -0.14;
          target.lElY = -1.28;

          target.lLegX = -0.82;
          target.lKneeX = 0.96;
          target.rLegX = 0.92;
          target.rKneeX = 0.18;
          target.rAnkleX = 0.44;
        } else {
          // Cold poised zanshin silhouette: one blade angled down-outboard, one reversed high across back
          const z = easeInOutQuad((p - 0.56) / 0.44);
          target.pelvisY = THREE.MathUtils.lerp(1.66, 1.84, z);
          target.pelvisPitch = THREE.MathUtils.lerp(0.42, 0.08, z);
          target.torsoPitch = THREE.MathUtils.lerp(0.18, -0.06, z);
          target.torsoYaw = THREE.MathUtils.lerp(1.24, -0.62, z);
          target.headPitch = 0.04;

          target.rShX = -0.24;
          target.rShZ = -0.86;
          target.rElX = -0.28;
          target.rElY = 0.42;

          target.lShX = -1.34;
          target.lShY = -0.88;
          target.lShZ = 0.24;
          target.lElX = -1.82;

          target.lLegX = -0.42;
          target.lKneeX = 0.56;
          target.rLegX = 0.34;
          target.rKneeX = 0.24;
        }
        break;
      }
    }

    return target;
  }

  /** Rotate a joint in its own coordinates, preserving the length of the arm. */
  private aimJoint(joint: THREE.Object3D, end: THREE.Object3D, goal: THREE.Vector3): void {
    joint.worldToLocal(end.getWorldPosition(this.tmpVec)).normalize();
    joint.worldToLocal(this.tmpLocalDir.copy(goal)).normalize();
    joint.quaternion.multiply(this.tmpQuat.setFromUnitVectors(this.tmpVec, this.tmpLocalDir));
  }

  /** 计算指定手臂当前真实可用最大臂展 (upperLen + lowerLen - 0.04)，按攻守各自体型独立约束 */
  private getMaxArmReach(side: 'left' | 'right'): number {
    const forearm = side === 'left' ? this.bones.leftForearm : this.bones.rightForearm;
    const socket = side === 'left' ? this.bones.sockets.leftHand : this.bones.sockets.rightHand;
    const upper = forearm.position.length();
    const lower = socket.getWorldPosition(this.tmpVec).distanceTo(forearm.getWorldPosition(this.tmpLocalDir));
    return Math.max(Math.abs(upper - lower) + 0.02, upper + lower - 0.04);
  }

  /** Two-bone solve to the shared knuckle contact point, with the elbow below the fist. */
  private poseClashArm(state: MechaRenderState): void {
    const { rightShoulder, rightForearm, sockets } = this.bones;
    const knuckle = sockets.rightHand;
    const shoulder = rightShoulder.getWorldPosition(this.clashElbow);
    this.clashGoal.set((state.position.x + state.targetPos.x) / 2, state.position.y + 2.25,
      (state.position.z + state.targetPos.z) / 2);
    const axis = this.clashAxis.subVectors(this.clashGoal, shoulder);
    const upper = rightForearm.position.length();
    const lower = knuckle.getWorldPosition(this.tmpVec).distanceTo(rightForearm.getWorldPosition(this.tmpLocalDir));
    const maxReach = Math.max(Math.abs(upper - lower) + 0.004, upper + lower - 0.04);
    const distance = THREE.MathUtils.clamp(axis.length(), Math.abs(upper - lower) + 0.002, maxReach);
    axis.normalize();
    const along = (upper * upper - lower * lower + distance * distance) / (2 * distance);
    const bend = Math.sqrt(Math.max(0, upper * upper - along * along));
    const pole = this.tmpVec.set(-Math.cos(state.yaw) * 0.4, -1, Math.sin(state.yaw) * 0.4);
    pole.addScaledVector(axis, -pole.dot(axis)).normalize();
    this.clashElbow.addScaledVector(axis, along).addScaledVector(pole, bend);
    this.aimJoint(rightShoulder, rightForearm, this.clashElbow);
    this.aimJoint(rightForearm, knuckle, this.clashGoal);
  }

  /** Precompute extremal local vertices of a fist mesh hull for exact surface-gap alignment. */
  private buildFistSupportCloud(fistGroup: THREE.Group): Float32Array {
    fistGroup.updateMatrixWorld(true);
    const invGroup = fistGroup.matrixWorld.clone().invert();
    const relMat = new THREE.Matrix4();
    const tv = new THREE.Vector3();
    const raw: number[] = [];
    fistGroup.traverseVisible((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      if (isVisualWeaponNode(obj, fistGroup)) return;
      const mat = obj.material as THREE.Material | undefined;
      if (!mat || mat.transparent || mat.visible === false) return;
      const pos = obj.geometry?.attributes?.position;
      if (!pos) return;
      relMat.multiplyMatrices(invGroup, obj.matrixWorld);
      for (let i = 0; i < pos.count; i++) {
        tv.set(pos.getX(i), pos.getY(i), pos.getZ(i)).applyMatrix4(relMat);
        raw.push(tv.x, tv.y, tv.z);
      }
    });
    const vertCount = raw.length / 3;
    if (vertCount === 0) return new Float32Array([0, -0.18, 0.10]);

    const chosen = new Set<number>();
    const pickExtreme = (dx: number, dy: number, dz: number) => {
      let bestIdx = 0;
      let bestDot = -Infinity;
      for (let i = 0; i < vertCount; i++) {
        const dot = raw[i * 3] * dx + raw[i * 3 + 1] * dy + raw[i * 3 + 2] * dz;
        if (dot > bestDot) {
          bestDot = dot;
          bestIdx = i;
        }
      }
      chosen.add(bestIdx);
    };

    // 26 cardinal/diagonal directions + 258 Fibonacci sphere directions cover every protruding rivet/corner
    for (let sx = -1; sx <= 1; sx++) {
      for (let sy = -1; sy <= 1; sy++) {
        for (let sz = -1; sz <= 1; sz++) {
          if (sx === 0 && sy === 0 && sz === 0) continue;
          const len = Math.hypot(sx, sy, sz);
          pickExtreme(sx / len, sy / len, sz / len);
        }
      }
    }
    const numDirs = 258;
    const golden = Math.PI * (3 - Math.sqrt(5));
    for (let d = 0; d < numDirs; d++) {
      const dy = 1 - (d / (numDirs - 1)) * 2;
      const r = Math.sqrt(Math.max(0, 1 - dy * dy));
      const theta = golden * d;
      pickExtreme(Math.cos(theta) * r, dy, Math.sin(theta) * r);
    }

    const out = new Float32Array(chosen.size * 3);
    let k = 0;
    for (const idx of chosen) {
      out[k++] = raw[idx * 3];
      out[k++] = raw[idx * 3 + 1];
      out[k++] = raw[idx * 3 + 2];
    }
    return out;
  }

  /** Build extremal opaque vertex cloud for a bone's direct child meshes (for fast exact grounding). */
  private buildBoneDirectSupportCloud(bone: THREE.Object3D): Float32Array {
    bone.updateMatrixWorld(true);
    const invBone = bone.matrixWorld.clone().invert();
    const relMat = new THREE.Matrix4();
    const tv = new THREE.Vector3();
    const raw: number[] = [];
    for (let c = 0; c < bone.children.length; c++) {
      const obj = bone.children[c];
      if (!(obj instanceof THREE.Mesh)) continue;
      if (isVisualWeaponNode(obj, bone)) continue;
      const mat = obj.material as THREE.Material | undefined;
      if (!mat || mat.transparent || mat.visible === false) continue;
      const pos = obj.geometry?.attributes?.position;
      if (!pos) continue;
      relMat.multiplyMatrices(invBone, obj.matrixWorld);
      for (let i = 0; i < pos.count; i++) {
        tv.set(pos.getX(i), pos.getY(i), pos.getZ(i)).applyMatrix4(relMat);
        raw.push(tv.x, tv.y, tv.z);
      }
    }
    const vertCount = raw.length / 3;
    if (vertCount === 0) return new Float32Array(0);

    const chosen = new Set<number>();
    const pickExtreme = (dx: number, dy: number, dz: number) => {
      let bestIdx = 0;
      let bestDot = -Infinity;
      for (let i = 0; i < vertCount; i++) {
        const dot = raw[i * 3] * dx + raw[i * 3 + 1] * dy + raw[i * 3 + 2] * dz;
        if (dot > bestDot) {
          bestDot = dot;
          bestIdx = i;
        }
      }
      chosen.add(bestIdx);
    };
    for (let sx = -1; sx <= 1; sx++) {
      for (let sy = -1; sy <= 1; sy++) {
        for (let sz = -1; sz <= 1; sz++) {
          if (sx === 0 && sy === 0 && sz === 0) continue;
          const len = Math.hypot(sx, sy, sz);
          pickExtreme(sx / len, sy / len, sz / len);
        }
      }
    }
    const numDirs = 64;
    const golden = Math.PI * (3 - Math.sqrt(5));
    for (let d = 0; d < numDirs; d++) {
      const dy = 1 - (d / (numDirs - 1)) * 2;
      const r = Math.sqrt(Math.max(0, 1 - dy * dy));
      const theta = golden * d;
      pickExtreme(Math.cos(theta) * r, dy, Math.sin(theta) * r);
    }
    const out = new Float32Array(chosen.size * 3);
    let k = 0;
    for (const idx of chosen) {
      out[k++] = raw[idx * 3];
      out[k++] = raw[idx * 3 + 1];
      out[k++] = raw[idx * 3 + 2];
    }
    return out;
  }

  /** Precompute all 15 opaque body bone support clouds for exact whole-body KO floor contact. */
  private buildBodyGroundParts(): ReadonlyArray<{ readonly bone: THREE.Object3D; readonly cloud: Float32Array }> {
    const b = this.bones;
    const bones: THREE.Object3D[] = [
      b.pelvis,
      b.torso,
      b.head,
      b.leftShoulder,
      b.leftForearm,
      b.leftFist,
      b.rightShoulder,
      b.rightForearm,
      b.rightFist,
      b.leftHip,
      b.leftKnee,
      b.leftAnkle,
      b.rightHip,
      b.rightKnee,
      b.rightAnkle,
    ];
    const parts: Array<{ readonly bone: THREE.Object3D; readonly cloud: Float32Array }> = [];
    for (let i = 0; i < bones.length; i++) {
      const cloud = this.buildBoneDirectSupportCloud(bones[i]);
      if (cloud.length > 0) {
        parts.push({ bone: bones[i], cloud });
      }
    }
    return parts;
  }

  /** Exact lowest world-space Y of an opaque support cloud (4 muls per vertex, zero allocations). */
  private measureCloudMinY(bone: THREE.Object3D, cloud: Float32Array): number {
    const e = bone.matrixWorld.elements;
    const e1 = e[1], e5 = e[5], e9 = e[9], e13 = e[13];
    let minY = Infinity;
    for (let i = 0; i < cloud.length; i += 3) {
      const y = e1 * cloud[i] + e5 * cloud[i + 1] + e9 * cloud[i + 2] + e13;
      if (y < minY) minY = y;
    }
    return minY;
  }

  /** Exact lowest world-space Y across all 15 opaque body parts (used for KO whole-body grounding). */
  private measureWholeBodyMinY(): number {
    let minY = Infinity;
    for (let i = 0; i < this.bodyGroundParts.length; i++) {
      const p = this.bodyGroundParts[i];
      const y = this.measureCloudMinY(p.bone, p.cloud);
      if (y < minY) minY = y;
    }
    return minY;
  }

  /** Precompute exact opaque fist triangle soup and static local AABB BVH (once at construction). */
  private buildFistExactMesh(fistGroup: THREE.Group): FistExactMesh {
    fistGroup.updateMatrixWorld(true);
    const invGroup = fistGroup.matrixWorld.clone().invert();
    const relMat = new THREE.Matrix4();
    const tv = new THREE.Vector3();
    const rawTris: number[] = [];

    fistGroup.traverseVisible((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      if (isVisualWeaponNode(obj, fistGroup)) return;
      const mat = obj.material as THREE.Material | undefined;
      if (!mat || mat.transparent || mat.visible === false) return;
      const geo = obj.geometry;
      const pos = geo?.attributes?.position;
      if (!pos) return;
      relMat.multiplyMatrices(invGroup, obj.matrixWorld);
      const index = geo.index;
      const triCount = index ? Math.floor(index.count / 3) : Math.floor(pos.count / 3);
      for (let t = 0; t < triCount; t++) {
        const i0 = index ? index.getX(t * 3) : t * 3;
        const i1 = index ? index.getX(t * 3 + 1) : t * 3 + 1;
        const i2 = index ? index.getX(t * 3 + 2) : t * 3 + 2;
        tv.set(pos.getX(i0), pos.getY(i0), pos.getZ(i0)).applyMatrix4(relMat);
        const ax = tv.x, ay = tv.y, az = tv.z;
        tv.set(pos.getX(i1), pos.getY(i1), pos.getZ(i1)).applyMatrix4(relMat);
        const bx = tv.x, by = tv.y, bz = tv.z;
        tv.set(pos.getX(i2), pos.getY(i2), pos.getZ(i2)).applyMatrix4(relMat);
        rawTris.push(ax, ay, az, bx, by, bz, tv.x, tv.y, tv.z);
      }
    });

    const triCount = rawTris.length / 9;
    const tris = new Float32Array(rawTris);
    const triBounds = new Float32Array(triCount * 6);
    const centroids = new Float32Array(triCount * 3);
    const triOrder = new Int32Array(triCount);

    for (let t = 0; t < triCount; t++) {
      triOrder[t] = t;
      const o = t * 9;
      const ax = tris[o], ay = tris[o + 1], az = tris[o + 2];
      const bx = tris[o + 3], by = tris[o + 4], bz = tris[o + 5];
      const cx = tris[o + 6], cy = tris[o + 7], cz = tris[o + 8];
      const b = t * 6;
      triBounds[b] = Math.min(ax, bx, cx);
      triBounds[b + 1] = Math.min(ay, by, cy);
      triBounds[b + 2] = Math.min(az, bz, cz);
      triBounds[b + 3] = Math.max(ax, bx, cx);
      triBounds[b + 4] = Math.max(ay, by, cy);
      triBounds[b + 5] = Math.max(az, bz, cz);
      centroids[t * 3] = (ax + bx + cx) / 3;
      centroids[t * 3 + 1] = (ay + by + cy) / 3;
      centroids[t * 3 + 2] = (az + bz + cz) / 3;
    }

    const maxNodes = Math.max(1, triCount * 2);
    const nodeBounds = new Float32Array(maxNodes * 6);
    const nodeLeft = new Int32Array(maxNodes);
    const nodeRight = new Int32Array(maxNodes);
    let nodeCount = 0;

    const buildNode = (start: number, count: number): number => {
      const idx = nodeCount++;
      let mnx = Infinity, mny = Infinity, mnz = Infinity;
      let mxx = -Infinity, mxy = -Infinity, mxz = -Infinity;
      let cmnx = Infinity, cmny = Infinity, cmnz = Infinity;
      let cmxx = -Infinity, cmxy = -Infinity, cmxz = -Infinity;
      for (let i = start; i < start + count; i++) {
        const ti = triOrder[i];
        const b = ti * 6;
        if (triBounds[b] < mnx) mnx = triBounds[b];
        if (triBounds[b + 1] < mny) mny = triBounds[b + 1];
        if (triBounds[b + 2] < mnz) mnz = triBounds[b + 2];
        if (triBounds[b + 3] > mxx) mxx = triBounds[b + 3];
        if (triBounds[b + 4] > mxy) mxy = triBounds[b + 4];
        if (triBounds[b + 5] > mxz) mxz = triBounds[b + 5];
        const cx = centroids[ti * 3], cy = centroids[ti * 3 + 1], cz = centroids[ti * 3 + 2];
        if (cx < cmnx) cmnx = cx; if (cx > cmxx) cmxx = cx;
        if (cy < cmny) cmny = cy; if (cy > cmxy) cmxy = cy;
        if (cz < cmnz) cmnz = cz; if (cz > cmxz) cmxz = cz;
      }
      const nb = idx * 6;
      nodeBounds[nb] = mnx; nodeBounds[nb + 1] = mny; nodeBounds[nb + 2] = mnz;
      nodeBounds[nb + 3] = mxx; nodeBounds[nb + 4] = mxy; nodeBounds[nb + 5] = mxz;

      if (count <= 8) {
        nodeLeft[idx] = ~start;
        nodeRight[idx] = ~count;
        return idx;
      }

      const ex = cmxx - cmnx, ey = cmxy - cmny, ez = cmxz - cmnz;
      const splitAxis = ex >= ey && ex >= ez ? 0 : (ey >= ez ? 1 : 2);
      const splitPos = splitAxis === 0 ? (cmnx + cmxx) * 0.5 : (splitAxis === 1 ? (cmny + cmxy) * 0.5 : (cmnz + cmxz) * 0.5);

      let i = start;
      let j = start + count - 1;
      while (i <= j) {
        if (centroids[triOrder[i] * 3 + splitAxis] < splitPos) {
          i++;
        } else {
          const tmp = triOrder[i];
          triOrder[i] = triOrder[j];
          triOrder[j] = tmp;
          j--;
        }
      }
      let leftCount = i - start;
      if (leftCount === 0 || leftCount === count) {
        leftCount = count >> 1;
      }
      nodeLeft[idx] = buildNode(start, leftCount);
      nodeRight[idx] = buildNode(start + leftCount, count - leftCount);
      return idx;
    };

    if (triCount > 0) {
      buildNode(0, triCount);
    } else {
      nodeBounds.set([0, 0, 0, 0, 0, 0]);
      nodeLeft[0] = ~0;
      nodeRight[0] = ~0;
      nodeCount = 1;
    }

    return {
      tris,
      triBounds,
      triCount,
      triOrder,
      nodeBounds: nodeBounds.subarray(0, nodeCount * 6),
      nodeLeft: nodeLeft.subarray(0, nodeCount),
      nodeRight: nodeRight.subarray(0, nodeCount),
      rootBounds: new Float32Array(nodeBounds.subarray(0, 6)),
    };
  }

  private hasValidParryBones(): boolean {
    const b = this.bones;
    return Boolean(
      b &&
        b.torso &&
        b.leftShoulder &&
        b.leftForearm &&
        b.leftFist &&
        b.rightShoulder &&
        b.rightForearm &&
        b.rightFist &&
        b.sockets?.leftHand &&
        b.sockets?.rightHand,
    );
  }

  /**
   * Find the actual farthest mesh vertex of the specified fist hull along `worldDir`.
   * Returns a REAL vertex on the outer fist surface (never a floating tangent-plane average),
   * guaranteeing exact clearance without extra curvature inflation.
   */
  private measureFistFrontVertex(
    side: 'left' | 'right',
    worldDir: THREE.Vector3,
    outVert: THREE.Vector3,
  ): number {
    const fist = side === 'left' ? this.bones.leftFist : this.bones.rightFist;
    const cloud = this.fistSupportClouds[side];
    const m = fist.matrixWorld;
    const count = cloud.length / 3;
    let maxDot = -Infinity;
    let bestIdx = -1;
    for (let i = 0; i < count; i++) {
      this.tmpVec.set(cloud[i * 3], cloud[i * 3 + 1], cloud[i * 3 + 2]).applyMatrix4(m);
      const d = this.tmpVec.dot(worldDir);
      if (d > maxDot) {
        maxDot = d;
        bestIdx = i;
      }
    }
    if (bestIdx >= 0) {
      outVert
        .set(cloud[bestIdx * 3], cloud[bestIdx * 3 + 1], cloud[bestIdx * 3 + 2])
        .applyMatrix4(m);
      return maxDot;
    }
    const sock = side === 'left' ? this.bones.sockets.leftHand : this.bones.sockets.rightHand;
    sock.getWorldPosition(outVert);
    return outVert.dot(worldDir);
  }

  /**
   * Compute the exact midpoint between the closest outer-hull vertex pair of two fists in world space,
   * guaranteeing symmetric `burstToGuard ≈ burstToIncoming ≈ surfaceGap / 2`.
   */
  private static computeClosestHullMidpoint(
    defRig: MechaRig,
    guardSide: 'left' | 'right',
    attRig: MechaRig,
    incomingSide: 'left' | 'right',
    outMid: THREE.Vector3,
  ): THREE.Vector3 {
    const defFist = guardSide === 'left' ? defRig.bones.leftFist : defRig.bones.rightFist;
    const attFist = incomingSide === 'left' ? attRig.bones.leftFist : attRig.bones.rightFist;
    const defCloud = defRig.fistSupportClouds[guardSide];
    const attCloud = attRig.fistSupportClouds[incomingSide];
    const dm = defFist.matrixWorld;
    const am = attFist.matrixWorld;
    const dc = defCloud.length / 3;
    const ac = attCloud.length / 3;

    const defWorld = new Float32Array(dc * 3);
    const v = defRig.tmpVec;
    for (let i = 0; i < dc; i++) {
      v.set(defCloud[i * 3], defCloud[i * 3 + 1], defCloud[i * 3 + 2]).applyMatrix4(dm);
      defWorld[i * 3] = v.x;
      defWorld[i * 3 + 1] = v.y;
      defWorld[i * 3 + 2] = v.z;
    }

    let bestDistSq = Infinity;
    let bx0 = 0, by0 = 0, bz0 = 0;
    let bx1 = 0, by1 = 0, bz1 = 0;
    for (let j = 0; j < ac; j++) {
      v.set(attCloud[j * 3], attCloud[j * 3 + 1], attCloud[j * 3 + 2]).applyMatrix4(am);
      const ax = v.x, ay = v.y, az = v.z;
      for (let i = 0; i < dc; i++) {
        const dx = defWorld[i * 3] - ax;
        const dy = defWorld[i * 3 + 1] - ay;
        const dz = defWorld[i * 3 + 2] - az;
        const d2 = dx * dx + dy * dy + dz * dz;
        if (d2 < bestDistSq) {
          bestDistSq = d2;
          bx0 = defWorld[i * 3]; by0 = defWorld[i * 3 + 1]; bz0 = defWorld[i * 3 + 2];
          bx1 = ax; by1 = ay; bz1 = az;
        }
      }
    }
    return outMid.set((bx0 + bx1) * 0.5, (by0 + by1) * 0.5, (bz0 + bz1) * 0.5);
  }

  /** Two-bone analytical IK for either arm with immediate matrix refresh for exact surface alignment. */
  private solveArmIk(
    side: 'left' | 'right',
    goalWorld: THREE.Vector3,
    poleHintWorld: THREE.Vector3,
    resetFist = true,
  ): void {
    const shoulder = side === 'left' ? this.bones.leftShoulder : this.bones.rightShoulder;
    const forearm = side === 'left' ? this.bones.leftForearm : this.bones.rightForearm;
    const fist = side === 'left' ? this.bones.leftFist : this.bones.rightFist;
    const socket = side === 'left' ? this.bones.sockets.leftHand : this.bones.sockets.rightHand;

    if (resetFist) {
      fist.rotation.set(0, 0, 0);
    }
    shoulder.updateMatrixWorld(true);

    const shPos = shoulder.getWorldPosition(this.clashElbow);
    const axis = this.clashAxis.subVectors(goalWorld, shPos);
    const upper = forearm.position.length();
    const lower = socket.getWorldPosition(this.tmpVec).distanceTo(forearm.getWorldPosition(this.tmpLocalDir));
    const distance = THREE.MathUtils.clamp(
      axis.length(),
      Math.abs(upper - lower) + 0.002,
      upper + lower - 0.002,
    );
    if (axis.lengthSq() < 1e-8) return;
    axis.normalize();

    const along = (upper * upper - lower * lower + distance * distance) / (2 * distance);
    const bend = Math.sqrt(Math.max(0, upper * upper - along * along));
    const pole = this.tmpVec.copy(poleHintWorld);
    pole.addScaledVector(axis, -pole.dot(axis));
    if (pole.lengthSq() < 1e-6) {
      pole.set(0, -1, 0).addScaledVector(axis, axis.y);
    }
    pole.normalize();

    this.clashElbow.addScaledVector(axis, along).addScaledVector(pole, bend);
    this.aimJoint(shoulder, forearm, this.clashElbow);
    shoulder.updateMatrixWorld(true);
    this.aimJoint(forearm, socket, goalWorld);
    forearm.updateMatrixWorld(true);
  }

  /** Capture an arm's current elbow bend plane so collision-only nudges never flip the elbow. */
  private computeCurrentElbowPole(
    side: 'left' | 'right',
    fallbackPole: THREE.Vector3,
    outPole: THREE.Vector3,
  ): THREE.Vector3 {
    const shoulder = side === 'left' ? this.bones.leftShoulder : this.bones.rightShoulder;
    const forearm = side === 'left' ? this.bones.leftForearm : this.bones.rightForearm;
    const socket = side === 'left' ? this.bones.sockets.leftHand : this.bones.sockets.rightHand;
    const shW = shoulder.getWorldPosition(this.tmpVec);
    const elW = forearm.getWorldPosition(this.clashElbow);
    const skW = socket.getWorldPosition(this.tmpLocalDir);
    const armAxis = this.clashAxis.subVectors(skW, shW);
    if (armAxis.lengthSq() > 1e-6) {
      armAxis.normalize();
      outPole.subVectors(elW, shW);
      outPole.addScaledVector(armAxis, -outPole.dot(armAxis));
      if (outPole.lengthSq() > 1e-5) {
        return outPole.normalize();
      }
    }
    return outPole.copy(fallbackPole);
  }

  /**
   * Evaluate exact convex-hull separation between two fists via AABB fast-reject + SAT.
   * Returns `bestGap` (>= clearance guarantees zero triangle intersection) and `bestAxis`
   * pointing from defender fist toward attacker fist (Minimum Translation Vector when < clearance).
   */
  private static evaluateFistPairSeparation(
    defRig: MechaRig,
    defSide: 'left' | 'right',
    attRig: MechaRig,
    attSide: 'left' | 'right',
    fighterAxis: THREE.Vector3,
    camSide: THREE.Vector3,
    clearance: number,
    outBestAxis: THREE.Vector3,
  ): number {
    const defFist = defSide === 'left' ? defRig.bones.leftFist : defRig.bones.rightFist;
    const attFist = attSide === 'left' ? attRig.bones.leftFist : attRig.bones.rightFist;
    const defCloud = defRig.fistSupportClouds[defSide];
    const attCloud = attRig.fistSupportClouds[attSide];
    const dm = defFist.matrixWorld;
    const am = attFist.matrixWorld;
    const dc = defCloud.length / 3;
    const ac = attCloud.length / 3;

    let dMinX = Infinity, dMinY = Infinity, dMinZ = Infinity;
    let dMaxX = -Infinity, dMaxY = -Infinity, dMaxZ = -Infinity;
    const dWorld = new Float32Array(dc * 3);
    const v = defRig.tmpVec;
    for (let i = 0; i < dc; i++) {
      v.set(defCloud[i * 3], defCloud[i * 3 + 1], defCloud[i * 3 + 2]).applyMatrix4(dm);
      dWorld[i * 3] = v.x;
      dWorld[i * 3 + 1] = v.y;
      dWorld[i * 3 + 2] = v.z;
      if (v.x < dMinX) dMinX = v.x;
      if (v.y < dMinY) dMinY = v.y;
      if (v.z < dMinZ) dMinZ = v.z;
      if (v.x > dMaxX) dMaxX = v.x;
      if (v.y > dMaxY) dMaxY = v.y;
      if (v.z > dMaxZ) dMaxZ = v.z;
    }

    let aMinX = Infinity, aMinY = Infinity, aMinZ = Infinity;
    let aMaxX = -Infinity, aMaxY = -Infinity, aMaxZ = -Infinity;
    const aWorld = new Float32Array(ac * 3);
    for (let j = 0; j < ac; j++) {
      v.set(attCloud[j * 3], attCloud[j * 3 + 1], attCloud[j * 3 + 2]).applyMatrix4(am);
      aWorld[j * 3] = v.x;
      aWorld[j * 3 + 1] = v.y;
      aWorld[j * 3 + 2] = v.z;
      if (v.x < aMinX) aMinX = v.x;
      if (v.y < aMinY) aMinY = v.y;
      if (v.z < aMinZ) aMinZ = v.z;
      if (v.x > aMaxX) aMaxX = v.x;
      if (v.y > aMaxY) aMaxY = v.y;
      if (v.z > aMaxZ) aMaxZ = v.z;
    }

    // Fast world-AABB reject: already strictly separated by >= clearance -> touch nothing
    const gx = Math.max(0, dMinX - aMaxX, aMinX - dMaxX);
    const gy = Math.max(0, dMinY - aMaxY, aMinY - dMaxY);
    const gz = Math.max(0, dMinZ - aMaxZ, aMinZ - dMaxZ);
    const aabbGap = Math.hypot(gx, gy, gz);
    if (aabbGap >= clearance) {
      return aabbGap;
    }

    const de = dm.elements;
    const ae = am.elements;
    const dBasis: THREE.Vector3[] = [
      new THREE.Vector3(de[0], de[1], de[2]).normalize(),
      new THREE.Vector3(de[4], de[5], de[6]).normalize(),
      new THREE.Vector3(de[8], de[9], de[10]).normalize(),
    ];
    const aBasis: THREE.Vector3[] = [
      new THREE.Vector3(ae[0], ae[1], ae[2]).normalize(),
      new THREE.Vector3(ae[4], ae[5], ae[6]).normalize(),
      new THREE.Vector3(ae[8], ae[9], ae[10]).normalize(),
    ];

    const cDir = new THREE.Vector3(
      (aMinX + aMaxX - dMinX - dMaxX) * 0.5,
      (aMinY + aMaxY - dMinY - dMaxY) * 0.5,
      (aMinZ + aMaxZ - dMinZ - dMaxZ) * 0.5,
    );
    const axes: THREE.Vector3[] = [];
    if (cDir.lengthSq() > 1e-8) {
      axes.push(cDir.normalize());
    }
    axes.push(
      fighterAxis.clone(),
      camSide.clone(),
      new THREE.Vector3(0, 1, 0),
      ...dBasis,
      ...aBasis,
    );

    let bestGap = -Infinity;
    outBestAxis.copy(fighterAxis);

    const testAxis = (ax: THREE.Vector3) => {
      const lenSq = ax.lengthSq();
      if (lenSq < 1e-8) return;
      const invLen = 1 / Math.sqrt(lenSq);
      const nx = ax.x * invLen;
      const ny = ax.y * invLen;
      const nz = ax.z * invLen;

      let dMin = Infinity, dMax = -Infinity;
      for (let i = 0; i < dc; i++) {
        const dot = dWorld[i * 3] * nx + dWorld[i * 3 + 1] * ny + dWorld[i * 3 + 2] * nz;
        if (dot < dMin) dMin = dot;
        if (dot > dMax) dMax = dot;
      }
      let aMin = Infinity, aMax = -Infinity;
      for (let j = 0; j < ac; j++) {
        const dot = aWorld[j * 3] * nx + aWorld[j * 3 + 1] * ny + aWorld[j * 3 + 2] * nz;
        if (dot < aMin) aMin = dot;
        if (dot > aMax) aMax = dot;
      }

      const gapPos = aMin - dMax;
      if (gapPos > bestGap) {
        bestGap = gapPos;
        outBestAxis.set(nx, ny, nz);
      }
      const gapNeg = dMin - aMax;
      if (gapNeg > bestGap) {
        bestGap = gapNeg;
        outBestAxis.set(-nx, -ny, -nz);
      }
    };

    for (let i = 0; i < axes.length; i++) {
      testAxis(axes[i]);
      if (bestGap >= clearance) return bestGap;
    }

    // Complete 3D SAT edge-edge cross products only when face/center axes did not already separate
    const cross = new THREE.Vector3();
    for (let i = 0; i < 3; i++) {
      for (let j = 0; j < 3; j++) {
        cross.crossVectors(dBasis[i], aBasis[j]);
        testAxis(cross);
        if (bestGap >= clearance) return bestGap;
      }
    }

    // Closest hull vertex pair direction catches oblique rounded-fist separations missed by discrete box axes
    let bestVDistSq = Infinity;
    let cdx = 0, cdy = 0, cdz = 0;
    for (let j = 0; j < ac; j++) {
      const ax = aWorld[j * 3], ay = aWorld[j * 3 + 1], az = aWorld[j * 3 + 2];
      for (let i = 0; i < dc; i++) {
        const dx = ax - dWorld[i * 3];
        const dy = ay - dWorld[i * 3 + 1];
        const dz = az - dWorld[i * 3 + 2];
        const d2 = dx * dx + dy * dy + dz * dz;
        if (d2 < bestVDistSq) {
          bestVDistSq = d2;
          cdx = dx; cdy = dy; cdz = dz;
        }
      }
    }
    if (bestVDistSq > 1e-10) {
      cross.set(cdx, cdy, cdz);
      testAxis(cross);
    }

    return bestGap;
  }

  private static readonly bvhStack = new Int32Array(64);
  private static readonly exactRelMat = new THREE.Matrix4();
  private static readonly exactInvDef = new THREE.Matrix4();
  private static readonly exactTmpDir = new THREE.Vector3();

  private static aabbDistSq(
    mnAx: number, mnAy: number, mnAz: number, mxAx: number, mxAy: number, mxAz: number,
    mnBx: number, mnBy: number, mnBz: number, mxBx: number, mxBy: number, mxBz: number,
  ): number {
    const dx = mnAx > mxBx ? mnAx - mxBx : (mnBx > mxAx ? mnBx - mxAx : 0);
    const dy = mnAy > mxBy ? mnAy - mxBy : (mnBy > mxAy ? mnBy - mxAy : 0);
    const dz = mnAz > mxBz ? mnAz - mxBz : (mnBz > mxAz ? mnBz - mxAz : 0);
    return dx * dx + dy * dy + dz * dz;
  }

  private static segTriPierce(
    ax: number, ay: number, az: number, bx: number, by: number, bz: number,
    t0x: number, t0y: number, t0z: number, t1x: number, t1y: number, t1z: number,
    t2x: number, t2y: number, t2z: number,
  ): boolean {
    const ux = t1x - t0x, uy = t1y - t0y, uz = t1z - t0z;
    const vx = t2x - t0x, vy = t2y - t0y, vz = t2z - t0z;
    const dx = bx - ax, dy = by - ay, dz = bz - az;
    const hx = dy * vz - dz * vy, hy = dz * vx - dx * vz, hz = dx * vy - dy * vx;
    const den = ux * hx + uy * hy + uz * hz;
    if (Math.abs(den) < 1e-13) return false;
    const inv = 1 / den;
    const wx = ax - t0x, wy = ay - t0y, wz = az - t0z;
    const s = (wx * hx + wy * hy + wz * hz) * inv;
    if (s < 0 || s > 1) return false;
    const qx = wy * uz - wz * uy, qy = wz * ux - wx * uz, qz = wx * uy - wy * ux;
    const t = (dx * qx + dy * qy + dz * qz) * inv;
    if (t < 0 || s + t > 1) return false;
    const r = (vx * qx + vy * qy + vz * qz) * inv;
    return r >= 0 && r <= 1;
  }

  /**
   * Exact opaque triangle-mesh distance & intersection check between two fists using defFist's
   * static local BVH. Early-exits at 0 on any triangle intersection and prunes any pair with
   * distance >= clearance. When 0 < dist < clearance, writes unit closest-point normal into outWorldDir.
   */
  private static evaluateExactFistPairMesh(
    defRig: MechaRig,
    defSide: 'left' | 'right',
    attRig: MechaRig,
    attSide: 'left' | 'right',
    clearance: number,
    outWorldDir: THREE.Vector3,
  ): number {
    const defMesh = defRig.fistExactMeshes[defSide];
    const attMesh = attRig.fistExactMeshes[attSide];
    if (defMesh.triCount === 0 || attMesh.triCount === 0) return clearance;

    const defFist = defSide === 'left' ? defRig.bones.leftFist : defRig.bones.rightFist;
    const attFist = attSide === 'left' ? attRig.bones.leftFist : attRig.bones.rightFist;
    const dm = defFist.matrixWorld;
    const am = attFist.matrixWorld;
    const rel = MechaRig.exactRelMat.multiplyMatrices(
      MechaRig.exactInvDef.copy(dm).invert(),
      am,
    ).elements;
    const r0 = rel[0], r1 = rel[1], r2 = rel[2];
    const r4 = rel[4], r5 = rel[5], r6 = rel[6];
    const r8 = rel[8], r9 = rel[9], r10 = rel[10];
    const r12 = rel[12], r13 = rel[13], r14 = rel[14];

    const defRoot = defMesh.rootBounds;
    const drMnX = defRoot[0], drMnY = defRoot[1], drMnZ = defRoot[2];
    const drMxX = defRoot[3], drMxY = defRoot[4], drMxZ = defRoot[5];

    const dTris = defMesh.tris;
    const dTriB = defMesh.triBounds;
    const dOrder = defMesh.triOrder;
    const nBounds = defMesh.nodeBounds;
    const nLeft = defMesh.nodeLeft;
    const nRight = defMesh.nodeRight;
    const aTris = attMesh.tris;
    const aCount = attMesh.triCount;
    const stack = MechaRig.bvhStack;

    const clearSq = clearance * clearance;
    let bestSq = clearSq;
    let hasClosest = false;
    let bestDx = 0, bestDy = 0, bestDz = 0;

    // Helper: point-to-segment squared distance + closest point offset (att - def)
    const testPointSeg = (
      px: number, py: number, pz: number,
      sx0: number, sy0: number, sz0: number,
      sx1: number, sy1: number, sz1: number,
      flipSign: boolean,
    ) => {
      const vx = sx1 - sx0, vy = sy1 - sy0, vz = sz1 - sz0;
      const vv = vx * vx + vy * vy + vz * vz;
      let t = vv > 1e-30 ? ((px - sx0) * vx + (py - sy0) * vy + (pz - sz0) * vz) / vv : 0;
      if (t < 0) t = 0; else if (t > 1) t = 1;
      const cx = sx0 + t * vx, cy = sy0 + t * vy, cz = sz0 + t * vz;
      const ex = px - cx, ey = py - cy, ez = pz - cz;
      const d2 = ex * ex + ey * ey + ez * ez;
      if (d2 < bestSq) {
        bestSq = d2;
        hasClosest = true;
        if (flipSign) { bestDx = -ex; bestDy = -ey; bestDz = -ez; }
        else { bestDx = ex; bestDy = ey; bestDz = ez; }
      }
    };

    // Helper: point-to-triangle squared distance (flipSign=false => p is att, tri is def)
    const testPointTri = (
      px: number, py: number, pz: number,
      t0x: number, t0y: number, t0z: number,
      t1x: number, t1y: number, t1z: number,
      t2x: number, t2y: number, t2z: number,
      flipSign: boolean,
    ) => {
      const ux = t1x - t0x, uy = t1y - t0y, uz = t1z - t0z;
      const vx = t2x - t0x, vy = t2y - t0y, vz = t2z - t0z;
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      const nn = nx * nx + ny * ny + nz * nz;
      if (nn > 1e-22) {
        const wx = px - t0x, wy = py - t0y, wz = pz - t0z;
        const c1x = wy * vz - wz * vy, c1y = wz * vx - wx * vz, c1z = wx * vy - wy * vx;
        const s = (c1x * nx + c1y * ny + c1z * nz) / nn;
        const c2x = uy * wz - uz * wy, c2y = uz * wx - ux * wz, c2z = ux * wy - uy * wx;
        const h = (c2x * nx + c2y * ny + c2z * nz) / nn;
        if (s >= 0 && h >= 0 && s + h <= 1) {
          const proj = (wx * nx + wy * ny + wz * nz) / nn;
          const ex = proj * nx, ey = proj * ny, ez = proj * nz;
          const d2 = ex * ex + ey * ey + ez * ez;
          if (d2 < bestSq) {
            bestSq = d2;
            hasClosest = true;
            if (flipSign) { bestDx = -ex; bestDy = -ey; bestDz = -ez; }
            else { bestDx = ex; bestDy = ey; bestDz = ez; }
          }
          return;
        }
      }
      testPointSeg(px, py, pz, t0x, t0y, t0z, t1x, t1y, t1z, flipSign);
      testPointSeg(px, py, pz, t0x, t0y, t0z, t2x, t2y, t2z, flipSign);
      testPointSeg(px, py, pz, t1x, t1y, t1z, t2x, t2y, t2z, flipSign);
    };

    // Helper: segment(att)-segment(def) squared distance
    const testSegSeg = (
      ax: number, ay: number, az: number, bx: number, by: number, bz: number,
      cx: number, cy: number, cz: number, dx: number, dy: number, dz: number,
    ) => {
      const ux = bx - ax, uy = by - ay, uz = bz - az;
      const vx = dx - cx, vy = dy - cy, vz = dz - cz;
      const wx = ax - cx, wy = ay - cy, wz = az - cz;
      const uu = ux * ux + uy * uy + uz * uz;
      const vv = vx * vx + vy * vy + vz * vz;
      const uv = ux * vx + uy * vy + uz * vz;
      const uw = ux * wx + uy * wy + uz * wz;
      const vw = vx * wx + vy * wy + vz * wz;
      const den = uu * vv - uv * uv;
      if (den > 1e-22) {
        const s = (uv * vw - vv * uw) / den;
        const t = (uu * vw - uv * uw) / den;
        if (s >= 0 && s <= 1 && t >= 0 && t <= 1) {
          const ex = wx + s * ux - t * vx;
          const ey = wy + s * uy - t * vy;
          const ez = wz + s * uz - t * vz;
          const d2 = ex * ex + ey * ey + ez * ez;
          if (d2 < bestSq) {
            bestSq = d2;
            hasClosest = true;
            bestDx = ex; bestDy = ey; bestDz = ez;
          }
          return;
        }
      }
      testPointSeg(ax, ay, az, cx, cy, cz, dx, dy, dz, false);
      testPointSeg(bx, by, bz, cx, cy, cz, dx, dy, dz, false);
      testPointSeg(cx, cy, cz, ax, ay, az, bx, by, bz, true);
      testPointSeg(dx, dy, dz, ax, ay, az, bx, by, bz, true);
    };

    for (let ai = 0; ai < aCount; ai++) {
      const ao = ai * 9;
      const lx0 = aTris[ao], ly0 = aTris[ao + 1], lz0 = aTris[ao + 2];
      const lx1 = aTris[ao + 3], ly1 = aTris[ao + 4], lz1 = aTris[ao + 5];
      const lx2 = aTris[ao + 6], ly2 = aTris[ao + 7], lz2 = aTris[ao + 8];

      const a0x = r0 * lx0 + r4 * ly0 + r8 * lz0 + r12;
      const a0y = r1 * lx0 + r5 * ly0 + r9 * lz0 + r13;
      const a0z = r2 * lx0 + r6 * ly0 + r10 * lz0 + r14;
      const a1x = r0 * lx1 + r4 * ly1 + r8 * lz1 + r12;
      const a1y = r1 * lx1 + r5 * ly1 + r9 * lz1 + r13;
      const a1z = r2 * lx1 + r6 * ly1 + r10 * lz1 + r14;
      const a2x = r0 * lx2 + r4 * ly2 + r8 * lz2 + r12;
      const a2y = r1 * lx2 + r5 * ly2 + r9 * lz2 + r13;
      const a2z = r2 * lx2 + r6 * ly2 + r10 * lz2 + r14;

      const aMnX = a0x < a1x ? (a0x < a2x ? a0x : a2x) : (a1x < a2x ? a1x : a2x);
      const aMnY = a0y < a1y ? (a0y < a2y ? a0y : a2y) : (a1y < a2y ? a1y : a2y);
      const aMnZ = a0z < a1z ? (a0z < a2z ? a0z : a2z) : (a1z < a2z ? a1z : a2z);
      const aMxX = a0x > a1x ? (a0x > a2x ? a0x : a2x) : (a1x > a2x ? a1x : a2x);
      const aMxY = a0y > a1y ? (a0y > a2y ? a0y : a2y) : (a1y > a2y ? a1y : a2y);
      const aMxZ = a0z > a1z ? (a0z > a2z ? a0z : a2z) : (a1z > a2z ? a1z : a2z);

      if (MechaRig.aabbDistSq(aMnX, aMnY, aMnZ, aMxX, aMxY, aMxZ, drMnX, drMnY, drMnZ, drMxX, drMxY, drMxZ) >= bestSq) {
        continue;
      }

      let sp = 0;
      stack[sp++] = 0;
      while (sp > 0) {
        const ni = stack[--sp];
        const nb = ni * 6;
        if (MechaRig.aabbDistSq(
          aMnX, aMnY, aMnZ, aMxX, aMxY, aMxZ,
          nBounds[nb], nBounds[nb + 1], nBounds[nb + 2], nBounds[nb + 3], nBounds[nb + 4], nBounds[nb + 5],
        ) >= bestSq) {
          continue;
        }
        const left = nLeft[ni];
        if (left < 0) {
          const start = ~left;
          const count = ~nRight[ni];
          for (let k = start; k < start + count; k++) {
            const di = dOrder[k];
            const db = di * 6;
            if (MechaRig.aabbDistSq(
              aMnX, aMnY, aMnZ, aMxX, aMxY, aMxZ,
              dTriB[db], dTriB[db + 1], dTriB[db + 2], dTriB[db + 3], dTriB[db + 4], dTriB[db + 5],
            ) >= bestSq) {
              continue;
            }
            const o = di * 9;
            const d0x = dTris[o], d0y = dTris[o + 1], d0z = dTris[o + 2];
            const d1x = dTris[o + 3], d1y = dTris[o + 4], d1z = dTris[o + 5];
            const d2x = dTris[o + 6], d2y = dTris[o + 7], d2z = dTris[o + 8];

            if (
              MechaRig.segTriPierce(a0x, a0y, a0z, a1x, a1y, a1z, d0x, d0y, d0z, d1x, d1y, d1z, d2x, d2y, d2z) ||
              MechaRig.segTriPierce(a1x, a1y, a1z, a2x, a2y, a2z, d0x, d0y, d0z, d1x, d1y, d1z, d2x, d2y, d2z) ||
              MechaRig.segTriPierce(a2x, a2y, a2z, a0x, a0y, a0z, d0x, d0y, d0z, d1x, d1y, d1z, d2x, d2y, d2z) ||
              MechaRig.segTriPierce(d0x, d0y, d0z, d1x, d1y, d1z, a0x, a0y, a0z, a1x, a1y, a1z, a2x, a2y, a2z) ||
              MechaRig.segTriPierce(d1x, d1y, d1z, d2x, d2y, d2z, a0x, a0y, a0z, a1x, a1y, a1z, a2x, a2y, a2z) ||
              MechaRig.segTriPierce(d2x, d2y, d2z, d0x, d0y, d0z, a0x, a0y, a0z, a1x, a1y, a1z, a2x, a2y, a2z)
            ) {
              return 0;
            }

            testPointTri(a0x, a0y, a0z, d0x, d0y, d0z, d1x, d1y, d1z, d2x, d2y, d2z, false);
            testPointTri(a1x, a1y, a1z, d0x, d0y, d0z, d1x, d1y, d1z, d2x, d2y, d2z, false);
            testPointTri(a2x, a2y, a2z, d0x, d0y, d0z, d1x, d1y, d1z, d2x, d2y, d2z, false);
            testPointTri(d0x, d0y, d0z, a0x, a0y, a0z, a1x, a1y, a1z, a2x, a2y, a2z, true);
            testPointTri(d1x, d1y, d1z, a0x, a0y, a0z, a1x, a1y, a1z, a2x, a2y, a2z, true);
            testPointTri(d2x, d2y, d2z, a0x, a0y, a0z, a1x, a1y, a1z, a2x, a2y, a2z, true);
            testSegSeg(a0x, a0y, a0z, a1x, a1y, a1z, d0x, d0y, d0z, d1x, d1y, d1z);
            testSegSeg(a0x, a0y, a0z, a1x, a1y, a1z, d1x, d1y, d1z, d2x, d2y, d2z);
            testSegSeg(a0x, a0y, a0z, a1x, a1y, a1z, d2x, d2y, d2z, d0x, d0y, d0z);
            testSegSeg(a1x, a1y, a1z, a2x, a2y, a2z, d0x, d0y, d0z, d1x, d1y, d1z);
            testSegSeg(a1x, a1y, a1z, a2x, a2y, a2z, d1x, d1y, d1z, d2x, d2y, d2z);
            testSegSeg(a1x, a1y, a1z, a2x, a2y, a2z, d2x, d2y, d2z, d0x, d0y, d0z);
            testSegSeg(a2x, a2y, a2z, a0x, a0y, a0z, d0x, d0y, d0z, d1x, d1y, d1z);
            testSegSeg(a2x, a2y, a2z, a0x, a0y, a0z, d1x, d1y, d1z, d2x, d2y, d2z);
            testSegSeg(a2x, a2y, a2z, a0x, a0y, a0z, d2x, d2y, d2z, d0x, d0y, d0z);
            if (bestSq <= 1e-16) return 0;
          }
        } else {
          stack[sp++] = left;
          stack[sp++] = nRight[ni];
        }
      }
    }

    if (!hasClosest || bestSq >= clearSq) return clearance;
    const dist = Math.sqrt(bestSq);
    if (dist > 1e-6) {
      MechaRig.exactTmpDir.set(bestDx, bestDy, bestDz).transformDirection(dm);
      if (MechaRig.exactTmpDir.lengthSq() > 1e-10) {
        outWorldDir.copy(MechaRig.exactTmpDir).normalize();
      }
    }
    return dist;
  }

  /**
   * One-way collision-only separation across all 4 fist pairs (L-L, L-R, R-L, R-R).
   * Fast AABB + SAT rejects already-separated pairs in ~0.02 ms; any close pair is verified against
   * the exact opaque triangle meshes so non-penetrating pairs with true surface gap >= clearance
   * suffer ZERO bone or vertex modification.
   */
  private separatePenetratingFistPairs(
    attackerRig: MechaRig,
    fighterAxis: THREE.Vector3,
    camSide: THREE.Vector3,
    clearance: number,
    fallbackPole: THREE.Vector3,
    preserveFistRotation: boolean,
    skipPair?: readonly ['left' | 'right', 'left' | 'right'],
  ): void {
    const pairs: ReadonlyArray<readonly ['left' | 'right', 'left' | 'right']> = [
      ['left', 'left'],
      ['left', 'right'],
      ['right', 'left'],
      ['right', 'right'],
    ];
    const sepAxis = new THREE.Vector3();
    const exactDir = new THREE.Vector3();
    const pushAxis = new THREE.Vector3();
    const defSockW = new THREE.Vector3();
    const attSockW = new THREE.Vector3();
    const defGoal = new THREE.Vector3();
    const attGoal = new THREE.Vector3();
    const defPole = new THREE.Vector3();
    const attPole = new THREE.Vector3();
    const beforeDef = new THREE.Vector3();
    const beforeAtt = new THREE.Vector3();
    let dirtyMatrices = false;

    for (let sweep = 0; sweep < 2; sweep++) {
      let anyMoved = false;
      for (let p = 0; p < pairs.length; p++) {
        const [dSide, aSide] = pairs[p];
        if (skipPair && dSide === skipPair[0] && aSide === skipPair[1]) continue;

        const dSock = dSide === 'left' ? this.bones.sockets.leftHand : this.bones.sockets.rightHand;
        const aSock = aSide === 'left' ? attackerRig.bones.sockets.leftHand : attackerRig.bones.sockets.rightHand;

        for (let iter = 0; iter < 5; iter++) {
          if (dirtyMatrices) {
            this.root.updateMatrixWorld(true);
            attackerRig.root.updateMatrixWorld(true);
            dirtyMatrices = false;
          }

          const satGap = MechaRig.evaluateFistPairSeparation(
            this,
            dSide,
            attackerRig,
            aSide,
            fighterAxis,
            camSide,
            clearance,
            sepAxis,
          );
          if (satGap >= clearance) break;

          // Exact real-triangle verification: never touch bones if true surface distance >= clearance
          exactDir.copy(sepAxis);
          const exactGap = MechaRig.evaluateExactFistPairMesh(
            this,
            dSide,
            attackerRig,
            aSide,
            clearance,
            exactDir,
          );
          if (exactGap >= clearance) break;

          anyMoved = true;
          dirtyMatrices = true;
          let needed: number;
          if (exactGap > 1e-5) {
            pushAxis.copy(exactDir);
            needed = clearance - exactGap + 0.0025;
          } else {
            pushAxis.copy(sepAxis);
            needed = Math.max(0.010, clearance - Math.min(satGap, 0) + 0.004);
          }
          const halfPush = needed * 0.5;

          this.computeCurrentElbowPole(dSide, fallbackPole, defPole);
          attackerRig.computeCurrentElbowPole(aSide, fallbackPole, attPole);
          dSock.getWorldPosition(defSockW);
          aSock.getWorldPosition(attSockW);
          beforeDef.copy(defSockW);
          beforeAtt.copy(attSockW);

          defGoal.copy(defSockW).addScaledVector(pushAxis, -halfPush);
          attGoal.copy(attSockW).addScaledVector(pushAxis, halfPush);
          this.solveArmIk(dSide, defGoal, defPole, !preserveFistRotation);
          attackerRig.solveArmIk(aSide, attGoal, attPole, !preserveFistRotation);

          // If one arm was clamped at its reach boundary, transfer the shortfall to the freer arm
          this.root.updateMatrixWorld(true);
          attackerRig.root.updateMatrixWorld(true);
          dSock.getWorldPosition(defSockW);
          aSock.getWorldPosition(attSockW);
          const defMoved = beforeDef.sub(defSockW).dot(pushAxis);
          const attMoved = attSockW.clone().sub(beforeAtt).dot(pushAxis);
          const defShort = Math.max(0, halfPush - defMoved);
          const attShort = Math.max(0, halfPush - attMoved);
          if (defShort > 0.003 && attShort < 0.002) {
            attGoal.copy(attSockW).addScaledVector(pushAxis, defShort);
            attackerRig.solveArmIk(aSide, attGoal, attPole, !preserveFistRotation);
          } else if (attShort > 0.003 && defShort < 0.002) {
            defGoal.copy(defSockW).addScaledVector(pushAxis, -attShort);
            this.solveArmIk(dSide, defGoal, defPole, !preserveFistRotation);
          }
        }
      }
      if (!anyMoved) break;
    }
    if (dirtyMatrices) {
      this.root.updateMatrixWorld(true);
      attackerRig.root.updateMatrixWorld(true);
    }
  }

  /**
   * Align defender's guarding glove and attacker's incoming glove in world space so their outer
   * mesh surfaces meet cleanly on the camera-visible side of the fighter corridor with both
   * non-contact off-hands cleared out of the camera sightline.
   * When `blend <= 1e-4`, runs one-way all-4-pair collision-only separation (leaving already
   * separated fists untouched).
   */
  public alignParryContact(
    attackerRig: IMechaRig,
    params: ParryContactParams,
    outContact?: THREE.Vector3,
  ): THREE.Vector3 {
    const out = outContact ?? new THREE.Vector3();
    if (!(attackerRig instanceof MechaRig) || !this.hasValidParryBones() || !attackerRig.hasValidParryBones()) {
      return this.getSocketWorldPos(params.guardHand, out);
    }

    const blend = THREE.MathUtils.clamp(params.blend, 0, 1);
    const clearance = THREE.MathUtils.clamp(params.surfaceClearance ?? 0.004, 0.001, 0.04);
    const guardAllPairs = params.preventAllPairPenetration !== false;

    const guardSide: 'left' | 'right' = params.guardHand === 'leftHand' ? 'left' : 'right';
    const incomingSide: 'left' | 'right' = params.incomingHand === 'leftHand' ? 'left' : 'right';
    const guardOffSide: 'left' | 'right' = guardSide === 'left' ? 'right' : 'left';
    const incomingOffSide: 'left' | 'right' = incomingSide === 'left' ? 'right' : 'left';

    this.root.updateMatrixWorld(true);
    attackerRig.root.updateMatrixWorld(true);

    // Fighter axis (defender -> attacker on XZ) & camera-visible lateral corridor vector
    const axis = new THREE.Vector3(
      attackerRig.root.position.x - this.root.position.x,
      0,
      attackerRig.root.position.z - this.root.position.z,
    );
    const bodyDist = axis.length();
    if (bodyDist < 1e-4) {
      axis.set(0, 0, 1);
    } else {
      axis.divideScalar(bodyDist);
    }
    const mid = new THREE.Vector3()
      .addVectors(this.root.position, attackerRig.root.position)
      .multiplyScalar(0.5);

    const camSide = new THREE.Vector3(-axis.z, 0, axis.x);
    const toCamX = params.cameraPos.x - mid.x;
    const toCamZ = params.cameraPos.z - mid.z;
    if (camSide.x * toCamX + camSide.z * toCamZ < 0) {
      camSide.negate();
    }

    const defSocket = this.bones.sockets[params.guardHand];
    const attSocket = attackerRig.bones.sockets[params.incomingHand];
    const fallbackPole = new THREE.Vector3(-camSide.x * 0.32, -1.0, -camSide.z * 0.32).normalize();

    if (blend <= 1e-4) {
      if (guardAllPairs) {
        this.separatePenetratingFistPairs(
          attackerRig,
          axis,
          camSide,
          clearance,
          fallbackPole,
          true,
        );
        this.root.updateMatrixWorld(true);
        attackerRig.root.updateMatrixWorld(true);
      }
      const aPos = new THREE.Vector3();
      defSocket.getWorldPosition(out);
      attSocket.getWorldPosition(aPos);
      return out.add(aPos).multiplyScalar(0.5);
    }

    // Snapshot pre-alignment quaternions for smooth blend 1 -> 0 release
    const defTorso = this.bones.torso;
    const defSh = guardSide === 'left' ? this.bones.leftShoulder : this.bones.rightShoulder;
    const defEl = guardSide === 'left' ? this.bones.leftForearm : this.bones.rightForearm;
    const defFi = guardSide === 'left' ? this.bones.leftFist : this.bones.rightFist;
    const defOffSh = guardOffSide === 'left' ? this.bones.leftShoulder : this.bones.rightShoulder;
    const defOffEl = guardOffSide === 'left' ? this.bones.leftForearm : this.bones.rightForearm;

    const attTorso = attackerRig.bones.torso;
    const attSh = incomingSide === 'left' ? attackerRig.bones.leftShoulder : attackerRig.bones.rightShoulder;
    const attEl = incomingSide === 'left' ? attackerRig.bones.leftForearm : attackerRig.bones.rightForearm;
    const attFi = incomingSide === 'left' ? attackerRig.bones.leftFist : attackerRig.bones.rightFist;
    const attOffSh = incomingOffSide === 'left' ? attackerRig.bones.leftShoulder : attackerRig.bones.rightShoulder;
    const attOffEl = incomingOffSide === 'left' ? attackerRig.bones.leftForearm : attackerRig.bones.rightForearm;

    const saved = [
      defTorso.quaternion.clone(),
      defSh.quaternion.clone(),
      defEl.quaternion.clone(),
      defFi.quaternion.clone(),
      defOffSh.quaternion.clone(),
      defOffEl.quaternion.clone(),
      attTorso.quaternion.clone(),
      attSh.quaternion.clone(),
      attEl.quaternion.clone(),
      attFi.quaternion.clone(),
      attOffSh.quaternion.clone(),
      attOffEl.quaternion.clone(),
    ];

    // Detect whether BOTH active shoulders sit on the camera-facing side (e.g. Valkyrie rightHand vs Ronin leftHand)
    const gSign = guardSide === 'left' ? 1 : -1;
    const aSign = incomingSide === 'left' ? 1 : -1;
    const defSideWorld = new THREE.Vector3(gSign, 0, 0).applyQuaternion(this.root.quaternion);
    const attSideWorld = new THREE.Vector3(aSign, 0, 0).applyQuaternion(attackerRig.root.quaternion);
    const bothOnCam = defSideWorld.dot(camSide) > 0.25 && attSideWorld.dot(camSide) > 0.25;

    if (bothOnCam) {
      // Open both near-side shoulders slightly back/away from camera so neither shoulder occludes the
      // contact sightline or jams the active elbow at < 0.35 m reach during lunge/dash right-hand impacts.
      defTorso.rotation.set(0.08, gSign * 0.16, gSign * 0.16);
      defOffSh.rotation.set(-0.34, -gSign * 0.38, -gSign * 0.24);
      defOffEl.rotation.set(-1.92, gSign * 0.28, 0);

      attTorso.rotation.set(0.04, aSign * 0.24, aSign * 0.18);
      attOffSh.rotation.set(0.52, -aSign * 0.34, -aSign * 0.38);
      attOffEl.rotation.set(-1.18, aSign * 0.20, 0);
    } else {
      // Proven geometry for opposite-side (L-L) and far-side (White-L vs Black-R) parries
      defTorso.rotation.set(0.18, -gSign * 0.42, gSign * 0.14);
      defOffSh.rotation.set(-0.34, -gSign * 0.38, -gSign * 0.24);
      defOffEl.rotation.set(-1.92, gSign * 0.28, 0);

      attTorso.rotation.set(0.16, -aSign * 0.56, -aSign * 0.08);
      attOffSh.rotation.set(0.52, -aSign * 0.34, -aSign * 0.38);
      attOffEl.rotation.set(-1.18, aSign * 0.20, 0);
    }

    this.root.updateMatrixWorld(true);
    attackerRig.root.updateMatrixWorld(true);

    const defShW = defSh.getWorldPosition(new THREE.Vector3());
    const attShW = attSh.getWorldPosition(new THREE.Vector3());
    const shMid = new THREE.Vector3().addVectors(defShW, attShW).multiplyScalar(0.5);
    const shDist = defShW.distanceTo(attShW);

    const avgHeightScale = (this.bodyScale.height + attackerRig.bodyScale.height) * 0.5;
    let contactGoal: THREE.Vector3;
    if (bothOnCam) {
      // Center along fighter axis between the two shoulders and project cleanly in front of BOTH
      // camera-side shoulders so the camera ray to the kissing gloves is 100% unobstructed.
      const defLat = (defShW.x - mid.x) * camSide.x + (defShW.z - mid.z) * camSide.z;
      const attLat = (attShW.x - mid.x) * camSide.x + (attShW.z - mid.z) * camSide.z;
      const shMidAlongAxis = (shMid.x - mid.x) * axis.x + (shMid.z - mid.z) * axis.z;
      const lateral = THREE.MathUtils.clamp(Math.max(0.46, Math.max(defLat, attLat) + 0.24), 0.44, 0.78);
      const goalY = THREE.MathUtils.clamp(
        shMid.y - 0.28 * avgHeightScale,
        mid.y + 2.24 * avgHeightScale,
        mid.y + 2.38 * avgHeightScale,
      );
      contactGoal = new THREE.Vector3(
        mid.x + axis.x * shMidAlongAxis + camSide.x * lateral,
        goalY,
        mid.z + axis.z * shMidAlongAxis + camSide.z * lateral,
      );
    } else {
      const lateral = THREE.MathUtils.clamp(0.42 - Math.max(0, shDist - 1.75) * 0.22, 0.16, 0.42);
      contactGoal = new THREE.Vector3(
        mid.x + camSide.x * lateral,
        mid.y + 2.38 * avgHeightScale,
        mid.z + camSide.z * lateral,
      );
    }

    // P1-2: 按攻守双方各自实际臂展 (upperLen + lowerLen - 0.04) 独立约束 contactGoal，支持异体型弹反零拉断
    const defMaxReach = this.getMaxArmReach(guardSide);
    const attMaxReach = attackerRig.getMaxArmReach(incomingSide);
    const reachConstraints: ReadonlyArray<readonly [THREE.Vector3, number]> = [
      [defShW, defMaxReach],
      [attShW, attMaxReach],
    ];
    for (let iter = 0; iter < 3; iter++) {
      for (let cIdx = 0; cIdx < reachConstraints.length; cIdx++) {
        const [shW, maxReach] = reachConstraints[cIdx];
        const d = contactGoal.distanceTo(shW);
        if (d > maxReach) {
          contactGoal.lerp(shMid, THREE.MathUtils.clamp((d - maxReach) / d + 0.06, 0, 0.85));
        }
      }
    }

    // Contact normal pointing from defender glove toward attacker glove
    const normal = axis.clone();
    const negNormal = normal.clone().negate();

    // Keep elbows below and away from camera so forearms never cross in front of the kissing gloves
    const poleHint = bothOnCam
      ? new THREE.Vector3(-camSide.x * 0.48, -1.0, -camSide.z * 0.48).normalize()
      : fallbackPole;

    const defGoal = new THREE.Vector3();
    const attGoal = new THREE.Vector3();
    const defVert = new THREE.Vector3();
    const attVert = new THREE.Vector3();
    const defSockW = new THREE.Vector3();
    const attSockW = new THREE.Vector3();
    const defErr = new THREE.Vector3();
    const attErr = new THREE.Vector3();
    // Outward recoil separation when blend decays 1 -> 0 so gloves separate smoothly without ever crossing
    const recoilSep = (1 - blend) * 0.26;
    const halfClear = clearance * 0.5 + recoilSep;

    // Pass 0: initial 2-bone IK to approximate contact faces
    defGoal.copy(contactGoal).addScaledVector(normal, -(0.07 + recoilSep));
    attGoal.copy(contactGoal).addScaledVector(normal, 0.07 + recoilSep);
    this.solveArmIk(guardSide, defGoal, poleHint);
    attackerRig.solveArmIk(incomingSide, attGoal, poleHint);

    // Pass 1..8: damped exact real-vertex surface calibration with convergence exit
    for (let pass = 0; pass < 8; pass++) {
      this.root.updateMatrixWorld(true);
      attackerRig.root.updateMatrixWorld(true);

      this.measureFistFrontVertex(guardSide, normal, defVert);
      attackerRig.measureFistFrontVertex(incomingSide, negNormal, attVert);
      defSocket.getWorldPosition(defSockW);
      attSocket.getWorldPosition(attSockW);

      defErr.copy(contactGoal).addScaledVector(normal, -halfClear).sub(defVert);
      attErr.copy(contactGoal).addScaledVector(normal, halfClear).sub(attVert);
      if (defErr.lengthSq() < 1e-7 && attErr.lengthSq() < 1e-7) break;

      const step = pass < 3 ? 1.0 : 0.72;
      defGoal.copy(defSockW).addScaledVector(defErr, step);
      attGoal.copy(attSockW).addScaledVector(attErr, step);

      this.solveArmIk(guardSide, defGoal, poleHint);
      attackerRig.solveArmIk(incomingSide, attGoal, poleHint);
    }

    // Exact surface-clearance verification at blend === 1 (guarantees zero penetration and exact gap)
    if (blend >= 0.9999) {
      for (let verifyPass = 0; verifyPass < 4; verifyPass++) {
        this.root.updateMatrixWorld(true);
        attackerRig.root.updateMatrixWorld(true);
        const defMax = this.measureFistFrontVertex(guardSide, normal, defVert);
        const attMin = -attackerRig.measureFistFrontVertex(incomingSide, negNormal, attVert);
        const normalGap = attMin - defMax;
        if (normalGap >= clearance - 0.0003 && normalGap <= clearance + 0.0010) break;

        const delta = (clearance - normalGap) * 0.5;
        defSocket.getWorldPosition(defSockW);
        attSocket.getWorldPosition(attSockW);
        defGoal.copy(defSockW).addScaledVector(normal, -delta);
        attGoal.copy(attSockW).addScaledVector(normal, delta);
        this.solveArmIk(guardSide, defGoal, poleHint);
        attackerRig.solveArmIk(incomingSide, attGoal, poleHint);
      }
      if (guardAllPairs) {
        this.separatePenetratingFistPairs(
          attackerRig,
          axis,
          camSide,
          clearance,
          poleHint,
          true,
          [guardSide, incomingSide],
        );
      }
    } else {
      // Smoothly blend back toward base updatePose quaternions as blend decays 1 -> 0
      const targets = [
        defTorso, defSh, defEl, defFi, defOffSh, defOffEl,
        attTorso, attSh, attEl, attFi, attOffSh, attOffEl,
      ];
      for (let i = 0; i < targets.length; i++) {
        this.tmpQuat.copy(targets[i].quaternion);
        targets[i].quaternion.copy(saved[i]).slerp(this.tmpQuat, blend);
      }

      // Separating-plane non-penetration guard during release on active pair + all 4 pairs
      for (let guardPass = 0; guardPass < 3; guardPass++) {
        this.root.updateMatrixWorld(true);
        attackerRig.root.updateMatrixWorld(true);
        const defMax = this.measureFistFrontVertex(guardSide, normal, defVert);
        const attMin = -attackerRig.measureFistFrontVertex(incomingSide, negNormal, attVert);
        const normalGap = attMin - defMax;
        if (normalGap >= clearance) break;
        const push = (clearance - normalGap) * 0.5 + 0.004;
        defSocket.getWorldPosition(defSockW);
        attSocket.getWorldPosition(attSockW);
        defGoal.copy(defSockW).addScaledVector(normal, -push);
        attGoal.copy(attSockW).addScaledVector(normal, push);
        this.solveArmIk(guardSide, defGoal, poleHint);
        attackerRig.solveArmIk(incomingSide, attGoal, poleHint);
      }
      if (guardAllPairs) {
        this.separatePenetratingFistPairs(
          attackerRig,
          axis,
          camSide,
          clearance,
          poleHint,
          true,
        );
      }
    }

    this.root.updateMatrixWorld(true);
    attackerRig.root.updateMatrixWorld(true);

    // Return exact midpoint of closest outer-hull vertex pair for symmetric VFX anchoring
    return MechaRig.computeClosestHullMidpoint(this, guardSide, attackerRig, incomingSide, out);
  }

  public updatePose(state: MechaRenderState, scaledDt: number, unscaledDt: number): void {
    const resolved = this.resolvePoseSpec(state);
    const meta = MechaRig.getPoseMeta(resolved.poseId);
    const prevMeta = MechaRig.getPoseMeta(this.lastPoseId);

    // KO 倒地动画在 hitstop 结束后使用真实展示步长
    const poseDt = meta.wholeBodyGround && scaledDt > 0 ? unscaledDt : scaledDt;
    const dt = Math.min(Math.max(poseDt, 0), 0.1);
    const realDt = Math.min(Math.max(unscaledDt, 0), 0.1);
    this.elapsedTime += dt;
    const t = this.elapsedTime;

    // 离开整周旋踢原语 (spinYaw) 时将 pelvisYaw 归约到 [-π, π]，防止回转抽搐
    if (prevMeta.spinYaw && !meta.spinYaw) {
      const twoPi = Math.PI * 2;
      let wrapped = ((this.pose.pelvisYaw % twoPi) + twoPi) % twoPi;
      if (wrapped > Math.PI) wrapped -= twoPi;
      this.pose.pelvisYaw = wrapped;
    }
    this.lastAction = state.action;
    this.lastPoseId = resolved.poseId;

    // 1. 根节点世界坐标（精准叠加 state.airHeight 实现真实腾空飞踢、高跃下砸与空中交锋！）
    const airH = state.airHeight ?? 0;
    this.root.position.set(state.position.x, state.position.y + airH, state.position.z);
    this.root.rotation.set(0, state.yaw, 0);

    // 2. 爆发力阻尼驱动 15 关节武术骨骼（原语解算 + 修饰器合成与解剖学限位）
    const rawTarget = this.computeTargetPose(state, t, resolved.poseId, resolved.tempoScale);
    if (state.action === 'ult_active') {
      // Bridge the charged silhouette and the follow-through instead of snapping between keyframes.
      const p = state.actionProgress;
      const pivot = resolved.poseId === 'pile_cataclysm_ult' ? 0.60 : 0.56;
      const entering = p < 0.13;
      if (entering || (resolved.poseId !== 'ult_dash' && p >= pivot && p < pivot + 0.14)) {
        const from = this.computeTargetPose(
          { ...state, actionProgress: entering ? 1 : pivot - 0.001 }, t,
          entering ? resolveUltChargePoseId(this.def.id) : resolved.poseId, 1,
        );
        const alpha = entering ? THREE.MathUtils.smoothstep(p, 0, 0.13)
          : THREE.MathUtils.smoothstep(p, pivot, pivot + 0.14);
        for (const name in rawTarget) {
          const key = name as keyof PoseTarget;
          rawTarget[key] = THREE.MathUtils.lerp(from[key] ?? 0, rawTarget[key] ?? 0, alpha);
        }
      }
    }
    const falling = meta.wholeBodyGround || (resolved.poseId === 'skid_knockback' && state.isKnockdown);
    const target = this.applyPoseModifier(rawTarget, falling ? 'ko_collapse' : resolved.poseId, resolved);
    // Release the arms first, then settle the hips. Recovery samples the final attack pose.
    const recovering = state.action === 'ult_recovery';
    const ultimate = state.action === 'ult_active' || recovering;
    const phase = recovering ? 1 : THREE.MathUtils.clamp(state.actionProgress, 0, 1);
    if (ultimate && phase > 0.36) {
      const idle = this.applyPoseModifier(
        this.computeTargetPose(state, t, 'idle_stance', 1), 'idle_stance',
        { amplitude: 1, pelvisYOffset: this.def.animProfile.baseModifier.pelvisYOffset ?? 0, mirror: resolved.mirror },
      );
      const recovery = recovering ? THREE.MathUtils.smoothstep(state.actionProgress, 0, 0.96) : 0;
      const releaseAt = resolved.poseId === 'ult_dash' ? 0.36 : resolved.poseId === 'pile_cataclysm_ult' ? 0.72 : 0.59;
      const arms = THREE.MathUtils.smoothstep(phase, releaseAt, 1) * 0.58;
      const body = THREE.MathUtils.smoothstep(phase, releaseAt + 0.05, 1) * 0.66;
      for (const name in target) {
        const key = name as keyof PoseTarget;
        const lead = /^[lr](Sh|El|Fist)/.test(key) ? arms : body;
        target[key] = THREE.MathUtils.lerp(target[key] ?? 0, idle[key] ?? 0, lead + (1 - lead) * recovery);
      }
      // Cushion the stop with both knees and guide the blades clear of the torso.
      const plant = Math.sin(Math.PI * body) * (1 - recovery);
      target.pelvisY -= plant * 0.10;
      target.lKneeX += plant * 0.17;
      target.rKneeX += plant * 0.13;
      if (resolved.poseId === 'iaido_moon_ult') target.rShX += plant * 0.43;
      if (resolved.poseId === 'zero_blitz_ult') target.rShZ -= plant * 0.28;
    }
    const baseLambda = meta.snappy ? 30.0 : 16.0;
    const snapLambda = falling ? 34 : baseLambda * resolved.snapScale;

    this.pose.pelvisY = damp(this.pose.pelvisY, target.pelvisY, snapLambda, dt);
    this.pose.pelvisPitch = damp(this.pose.pelvisPitch, target.pelvisPitch, snapLambda, dt);
    this.pose.pelvisYaw = meta.spinYaw
      ? damp(this.pose.pelvisYaw, target.pelvisYaw, 42.0 * resolved.snapScale, dt)
      : damp(this.pose.pelvisYaw, target.pelvisYaw, snapLambda, dt);
    this.pose.pelvisRoll = damp(this.pose.pelvisRoll, target.pelvisRoll, snapLambda, dt);

    this.pose.torsoPitch = damp(this.pose.torsoPitch, target.torsoPitch, snapLambda, dt);
    this.pose.torsoYaw = damp(this.pose.torsoYaw, target.torsoYaw, snapLambda, dt);
    this.pose.torsoRoll = damp(this.pose.torsoRoll, target.torsoRoll, snapLambda, dt);
    this.pose.headPitch = damp(this.pose.headPitch, target.headPitch, snapLambda, dt);
    this.pose.headRoll = damp(this.pose.headRoll, target.headRoll, snapLambda, dt);

    this.pose.rShX = damp(this.pose.rShX, target.rShX, snapLambda, dt);
    this.pose.rShY = damp(this.pose.rShY, target.rShY, snapLambda, dt);
    this.pose.rShZ = damp(this.pose.rShZ, target.rShZ, snapLambda, dt);
    this.pose.rElX = damp(this.pose.rElX, target.rElX, snapLambda, dt);
    this.pose.rElY = damp(this.pose.rElY, target.rElY, snapLambda, dt);
    this.pose.rFistX = damp(this.pose.rFistX, target.rFistX, snapLambda, dt);

    this.pose.lShX = damp(this.pose.lShX, target.lShX, snapLambda, dt);
    this.pose.lShY = damp(this.pose.lShY, target.lShY, snapLambda, dt);
    this.pose.lShZ = damp(this.pose.lShZ, target.lShZ, snapLambda, dt);
    this.pose.lElX = damp(this.pose.lElX, target.lElX, snapLambda, dt);
    this.pose.lElY = damp(this.pose.lElY, target.lElY, snapLambda, dt);
    this.pose.lFistX = damp(this.pose.lFistX, target.lFistX, snapLambda, dt);

    this.pose.lLegX = damp(this.pose.lLegX, target.lLegX, snapLambda, dt);
    this.pose.lLegZ = damp(this.pose.lLegZ, target.lLegZ, snapLambda, dt);
    this.pose.lKneeX = damp(this.pose.lKneeX, target.lKneeX, snapLambda, dt);
    this.pose.lAnkleX = damp(this.pose.lAnkleX, target.lAnkleX, snapLambda, dt);

    this.pose.rLegX = damp(this.pose.rLegX, target.rLegX, snapLambda, dt);
    this.pose.rLegZ = damp(this.pose.rLegZ, target.rLegZ, snapLambda, dt);
    this.pose.rKneeX = damp(this.pose.rKneeX, target.rKneeX, snapLambda, dt);
    this.pose.rAnkleX = damp(this.pose.rAnkleX, target.rAnkleX, snapLambda, dt);

    // 2.5 受击钢铁物理微震 (0.065s 干脆物理仰震，彻底拒绝全身刷白！)
    let jitterPitch = 0;
    let jitterYaw = 0;
    if (this.recoilJitterTime > 0) {
      this.recoilJitterTime = Math.max(0, this.recoilJitterTime - realDt);
      const decay = this.recoilJitterTime / 0.065;
      const osc = Math.sin(this.recoilJitterTime * 210.0);
      jitterPitch =
        -0.10 * this.recoilJitterStrength * decay + osc * 0.042 * this.recoilJitterStrength * decay;
      jitterYaw =
        Math.cos(this.recoilJitterTime * 190.0) * 0.058 * this.recoilJitterStrength * decay;
      if (this.recoilJitterTime <= 0) {
        this.recoilJitterStrength = 0;
      }
    }

    // 写入 15 关节 Transform
    const b = this.bones;
    b.pelvis.position.y = this.pose.pelvisY;
    b.pelvis.rotation.set(this.pose.pelvisPitch, this.pose.pelvisYaw, this.pose.pelvisRoll);
    b.torso.rotation.set(
      this.pose.torsoPitch + jitterPitch,
      this.pose.torsoYaw + jitterYaw,
      this.pose.torsoRoll,
    );

    // 头部死盯锁定目标 + 格斗闪避/受击仰头
    const dx = state.targetPos.x - state.position.x;
    const dz = state.targetPos.z - state.position.z;
    const aimWorldYaw = Math.atan2(dx, dz);
    let relYaw = aimWorldYaw - state.yaw - this.pose.torsoYaw - this.pose.pelvisYaw;
    while (relYaw > Math.PI) relYaw -= Math.PI * 2;
    while (relYaw < -Math.PI) relYaw += Math.PI * 2;
    const headTargetYaw =
      target.headYaw !== undefined
        ? target.headYaw
        : meta.spinYaw
          ? 0
          : THREE.MathUtils.clamp(relYaw, -0.62, 0.62);
    b.head.rotation.set(
      this.pose.headPitch + jitterPitch * 1.4,
      damp(b.head.rotation.y, headTargetYaw, 14, dt),
      this.pose.headRoll,
    );

    b.rightShoulder.rotation.set(this.pose.rShX, this.pose.rShY, this.pose.rShZ);
    b.rightForearm.rotation.set(this.pose.rElX, this.pose.rElY, 0);
    b.rightFist.rotation.set(this.pose.rFistX, 0, 0);

    b.leftShoulder.rotation.set(this.pose.lShX, this.pose.lShY, this.pose.lShZ);
    b.leftForearm.rotation.set(this.pose.lElX, this.pose.lElY, 0);
    b.leftFist.rotation.set(this.pose.lFistX, 0, 0);

    b.leftHip.rotation.set(this.pose.lLegX, 0, this.pose.lLegZ);
    b.leftKnee.rotation.set(this.pose.lKneeX, 0, 0);
    b.leftAnkle.rotation.set(this.pose.lAnkleX, 0, 0);

    b.rightHip.rotation.set(this.pose.rLegX, 0, this.pose.rLegZ);
    b.rightKnee.rotation.set(this.pose.rKneeX, 0, 0);
    b.rightAnkle.rotation.set(this.pose.rAnkleX, 0, 0);

    // 2.8 真实靴底/整身承重点接地约束（不透明停机坪顶面 Y = 0.000m；实零贴合，适配任意 bodyScale！）
    const GROUND_TARGET_Y = 0.0001;
    this.root.updateMatrixWorld(true);
    const isAirborne = airH > 0.001 || state.position.y > 0.001;
    if (falling) {
      const wholeMinY = this.measureWholeBodyMinY();
      if (Number.isFinite(wholeMinY)) {
        if (!isAirborne || wholeMinY < GROUND_TARGET_Y) {
          b.pelvis.position.y += GROUND_TARGET_Y - wholeMinY;
          this.root.updateMatrixWorld(true);
        }
      }
    } else {
      const bootMinY = Math.min(
        this.measureCloudMinY(b.leftAnkle, this.bootSupportClouds.left),
        this.measureCloudMinY(b.rightAnkle, this.bootSupportClouds.right),
      );
      if (Number.isFinite(bootMinY)) {
        const isLeapingAction = isAirborne || meta.leaping;
        if (isLeapingAction) {
          if (bootMinY < GROUND_TARGET_Y) {
            b.pelvis.position.y += GROUND_TARGET_Y - bootMinY;
            this.root.updateMatrixWorld(true);
          }
        } else {
          b.pelvis.position.y += GROUND_TARGET_Y - bootMinY;
          this.root.updateMatrixWorld(true);
        }
      }
    }

    if (meta.useClashIk) this.poseClashArm(state);

    // 2.9 v5.5 Zero-GC 次级外挂武装与翼尾动态驱动（翼展张开、太刀抽刀角、打桩尖锥爆伸、攻城钳开合、斗篷波浪防穿地）
    const pNorm = phase;
    const hSpeed = Math.hypot(state.velocity.x, state.velocity.z);
    const pid = resolved.poseId;

    if (this.wingLeftGroup && this.wingRightGroup) {
      const flarePose =
        pid === 'dash_burst' ||
        pid === 'ult_charge' ||
        pid === 'valk_ult_charge' ||
        pid === 'phantom_ult_charge' ||
        pid === 'ult_dash' ||
        pid === 'flying_knee' ||
        pid === 'spin_kick' ||
        pid === 'aerial_slam' ||
        pid === 'phase_strike' ||
        pid === 'twin_scissor_spin' ||
        pid === 'phase_dive_xcut' ||
        pid === 'zero_blitz_ult' ||
        pid === 'mist_evade_guard' ||
        state.isDashing ||
        airH > 0.2;
      const targetFlare = state.isKo
        ? -0.35
        : flarePose && (!ultimate || phase < 0.61)
          ? 1.0
          : THREE.MathUtils.clamp(hSpeed / 14.0, 0, 0.55);
      this.curWingFlare = damp(this.curWingFlare, targetFlare, 12, dt);
      const breathe = state.isKo ? 0 : Math.sin(t * 2.4 + this.def.animProfile.idlePhaseOffset) * 0.032;
      const baseSweep = this.def.assembly.spineStyle === 'thruster_fins' ? 0.34 : 0.52;
      const sweepY = baseSweep - this.curWingFlare * 0.20 + breathe;
      const liftZ = this.curWingFlare * 0.14 + breathe * 0.6;
      this.wingLeftGroup.rotation.set(0, sweepY, liftZ);
      this.wingRightGroup.rotation.set(0, -sweepY, -liftZ);
    }

    if (this.bladeGroup) {
      let targetDrawX = -0.24;
      let targetDrawZ = 0.0;
      if (state.isKo) {
        targetDrawX = THREE.MathUtils.lerp(-0.45, 0.48, THREE.MathUtils.smoothstep(pNorm, 0.46, 0.78));
      } else if (state.isKnockdown) {
        const resting = THREE.MathUtils.smoothstep(pNorm, 0.28, 0.43)
          * (1 - THREE.MathUtils.smoothstep(pNorm, 0.55, 0.75));
        targetDrawX = THREE.MathUtils.lerp(-0.24, 0.45, resting);
      } else if (pid === 'iaido_hilt_check') {
        targetDrawX = 0.84;
      } else if (pid === 'ronin_ult_charge') {
        targetDrawX = THREE.MathUtils.lerp(0.84, 0.34, pNorm);
        targetDrawZ = 0.20;
      } else if (pid === 'iaido_moon_ult') {
        targetDrawX = 0.34 - 0.38 * THREE.MathUtils.smoothstep(pNorm, 0.08, 0.2)
          - 0.20 * THREE.MathUtils.smoothstep(pNorm, 0.67, 1);
      } else if (pid === 'low_lunge') {
        targetDrawX = 0.0;
      } else if (pid === 'iaido_guard') {
        targetDrawX = 0.14;
        targetDrawZ = 0.16;
      } else if (
        pid === 'katana_slash_h' ||
        pid === 'katana_cleave_v' ||
        pid === 'iaido_counter' ||
        pid === 'katana_whirl_slash' ||
        pid === 'katana_meteor_cleave'
      ) {
        targetDrawX = 0.0;
      }
      this.curBladeDrawX = damp(this.curBladeDrawX, targetDrawX, 24, dt);
      this.curBladeDrawZ = damp(this.curBladeDrawZ, targetDrawZ, 24, dt);
      this.bladeGroup.rotation.set(this.curBladeDrawX, 0, this.curBladeDrawZ);

      // v5.5 Zero-GC Ronin katana blade-tip floor-clearance clamp (guarantee tip Y >= 0.22m in all non-KO frames)
      if (!state.isKo) {
        this.root.updateMatrixWorld(true);
        const bladeTip = this.bones.sockets.bladeTip;
        if (bladeTip.matrixWorld.elements[13] < 0.22) {
          const baseShX = b.rightShoulder.rotation.x;
          const baseTipY = bladeTip.matrixWorld.elements[13];
          b.rightShoulder.rotation.x = baseShX - 0.05;
          b.rightShoulder.updateMatrixWorld(true);
          const dir = bladeTip.matrixWorld.elements[13] >= baseTipY ? -1 : 1;
          b.rightShoulder.rotation.x = baseShX;
          b.rightShoulder.updateMatrixWorld(true);
          for (let iter = 0; iter < 10; iter++) {
            const tipY = bladeTip.matrixWorld.elements[13];
            if (tipY >= 0.22) break;
            const step = Math.min(0.40, (0.22 - tipY) * 0.48 + 0.06) * dir;
            b.rightShoulder.rotation.x += step;
            b.rightShoulder.updateMatrixWorld(true);
          }
          // Fallback: if extreme torso pitch still leaves tip low, fold bladeGroup hinge upward
          if (bladeTip.matrixWorld.elements[13] < 0.22) {
            const bBaseX = this.bladeGroup.rotation.x;
            const bBaseY = bladeTip.matrixWorld.elements[13];
            this.bladeGroup.rotation.x = bBaseX + 0.05;
            this.bladeGroup.updateMatrixWorld(true);
            const bDir = bladeTip.matrixWorld.elements[13] >= bBaseY ? 1 : -1;
            this.bladeGroup.rotation.x = bBaseX;
            this.bladeGroup.updateMatrixWorld(true);
            for (let iter = 0; iter < 10; iter++) {
              const tipY = bladeTip.matrixWorld.elements[13];
              if (tipY >= 0.22) break;
              this.bladeGroup.rotation.x += Math.min(0.35, (0.22 - tipY) * 0.45 + 0.05) * bDir;
              this.bladeGroup.updateMatrixWorld(true);
            }
          }
        }
      }
    }

    if (this.sayaGroup) {
      const swayX = Math.sin(t * 2.8 + this.def.animProfile.idlePhaseOffset) * 0.025 + THREE.MathUtils.clamp(hSpeed / 22.0, 0, 0.14);
      const swayY = -0.18 - THREE.MathUtils.clamp(this.pose.torsoYaw * 0.14, -0.18, 0.18);
      this.sayaGroup.rotation.set(this.sayaBaseRotX + swayX, swayY, 0);
    }

    if (this.bunkerSpikeGroup) {
      let targetExt = 0.0;
      if (pid === 'titan_ult_charge' && pNorm > 0.45) {
        targetExt = -0.28;
      } else if (pid === 'piston_hammer' && pNorm > 0.24 && pNorm < 0.72) {
        targetExt = -0.65;
      } else if (pid === 'bunker_counter' && pNorm > 0.30 && pNorm < 0.78) {
        targetExt = -0.65;
      } else if (pid === 'bunker_quake_slam' && pNorm > 0.44 && pNorm < 0.86) {
        targetExt = -0.65;
      } else if (pid === 'pile_cataclysm_ult' && pNorm > 0.18 && pNorm < 0.82) {
        targetExt = -0.72;
      }
      this.curBunkerExt = damp(this.curBunkerExt, targetExt, targetExt < this.curBunkerExt ? 42 : 14, dt);
      this.bunkerSpikeGroup.position.y = this.curBunkerExt;
    }

    if (this.clawFingerGroups.length > 0) {
      let targetSpread = Math.sin(t * 2.2) * 0.035;
      if (pid === 'twin_smash' || pid === 'heavy_sweep' || pid === 'shoulder_ram' || pid === 'titan_ult_charge') {
        targetSpread = 0.26;
      } else if (pid === 'fortress_brace' || pid === 'bunker_counter') {
        targetSpread = -0.22;
      }
      this.curClawSpread = damp(this.curClawSpread, targetSpread, 14, dt);
      for (let i = 0; i < this.clawFingerGroups.length; i++) {
        this.clawFingerGroups[i].rotation.z = this.curClawSpread;
      }
    }

    if (this.capeTailChains.length > 0) {
      const speedLift = THREE.MathUtils.clamp(hSpeed / 12.0, 0, 1.0) * 0.62 + (state.isDashing ? 0.30 : 0) + (airH > 0.2 ? 0.22 : 0);
      const waveFreq = 4.0 + Math.min(hSpeed, 18) * 0.52;
      const waveAmp = state.isKo ? 0.0 : 0.09 + Math.min(hSpeed, 14) * 0.012;
      const segLen = this.capeTailSegLen;

      for (let cIdx = 0; cIdx < this.capeTailChains.length; cIdx++) {
        const chain = this.capeTailChains[cIdx];
        const sideSign = cIdx === 0 ? -1 : 1;
        for (let s = 0; s < chain.length; s++) {
          const seg = chain[s];
          const phase = t * waveFreq - s * 0.85 + cIdx * 1.15;
          const waveX = Math.sin(phase) * waveAmp * (1 + s * 0.20);
          const waveZ = Math.cos(phase * 0.78) * waveAmp * 0.72 * (1 + s * 0.20);
          const restZ = s === 0 ? 0.48 : s === 1 ? 0.22 : s === 2 ? -0.24 : -0.14;
          const restX = s === 0 ? 0.30 : s === 1 ? 0.16 : s === 2 ? -0.14 : 0.12;
          if (s === 0) {
            seg.rotation.set(restX + speedLift + waveX, sideSign * 0.20, sideSign * restZ + waveZ);
          } else {
            seg.rotation.set(restX + waveX, 0, sideSign * restZ + waveZ);
          }
        }
      }
      // Refresh world matrices & clamp every cape-tail segment tip strictly to minY >= 0.25m (zero GC)
      this.root.updateMatrixWorld(true);
      let adjusted = false;
      for (let cIdx = 0; cIdx < this.capeTailChains.length; cIdx++) {
        const chain = this.capeTailChains[cIdx];
        for (let s = 0; s < chain.length; s++) {
          const seg = chain[s];
          const e = seg.matrixWorld.elements;
          const tipY = e[13] - e[5] * segLen;
          if (tipY < 0.25) {
            const lift = Math.min(1.45, (0.25 - tipY) / segLen + 0.10);
            seg.rotation.x += lift;
            seg.updateMatrixWorld(true);
            adjusted = true;
          }
        }
      }
      if (adjusted) {
        this.root.updateMatrixWorld(true);
      }
    }

    // 3. 极度克制微喷口尾焰：严格由 POSE_PRIMITIVE_META.burstJet 驱动（硬帽 <= 1.38）
    const isAirBurst = airH > 0.35 || state.position.y > 0.55;
    const poseBurstJet =
      typeof meta.burstJet === 'boolean'
        ? meta.burstJet
        : state.actionProgress > meta.burstJet.minP && state.actionProgress < meta.burstJet.maxP;
    const isBurstJet = ultimate ? phase < 0.48 : state.isDashing || poseBurstJet || isAirBurst;

    const targetThrust = state.isKo ? 0.0 : isBurstJet ? Math.min(1.38, 1.08 + state.boostIntensity * 0.30) : 0.0;
    this.currentThrust = damp(this.currentThrust, targetThrust, isBurstJet ? 28 : 22, dt);
    if (this.currentThrust < 0.015) this.currentThrust = 0.0;

    this.thrusterMat.uniforms.uTime.value = t;
    this.thrusterMat.uniforms.uThrust.value = this.currentThrust;
    const showFlame = this.currentThrust > 0.02;
    for (let i = 0; i < this.thrusterFlames.length; i++) {
      this.thrusterFlames[i].visible = showFlame;
    }

    // 4. 材质状态同步（五大实体材质恒定零自发光！仅 fistGlowMat 随 fistChargeGlow 点亮）
    this.localHitFlash = Math.max(state.hitFlash, this.localHitFlash - realDt * 12.0);
    const fistGlow =
      state.fistChargeGlow !== undefined
        ? state.fistChargeGlow
        : meta.defaultFistGlow === 'charge'
          ? Math.max(0.35, state.chargeRatio)
          : meta.defaultFistGlow === 'none'
            ? 0.0
            : meta.defaultFistGlow;

    this.materials.updateVisualState({
      hitFlash: this.localHitFlash,
      overdrive: state.isOverdrive || this.overdriveOverride,
      phaseTwo: state.isPhaseTwo,
      overclocked: state.isOverclocked,
      chargeRatio: state.chargeRatio,
      fistChargeGlow: ultimate ? fistGlow * (1 - THREE.MathUtils.smoothstep(phase, 0.52, 0.96)) : fistGlow,
      phaseShiftAlpha: state.phaseShiftAlpha,
      isKo: state.isKo,
      time: t,
    });

    // 5. 彻底取消大泡泡护盾球！仅在受击格挡/弹反瞬间于交叉小臂前方闪出极小冲击偏转弧光（同步适配 bodyScale）
    this.localShieldHit = Math.max(state.shieldHitFlash, this.localShieldHit - dt * 6.5);
    this.localParryFlash = Math.max(state.parryFlash, this.localParryFlash - dt * 5.0);

    // Cap non-parry additive block flash <= 0.14 (and uHitFlash <= 0.35) so it never blows out into a white orb
    const isParryGlow = this.localParryFlash > 0.05;
    const guardFlashOpacity = state.isKo
      ? 0
      : Math.max(this.localShieldHit * 0.14, this.localParryFlash * 0.72);

    this.shieldMesh.visible = guardFlashOpacity > 0.04;
    if (this.shieldMesh.visible) {
      this.shieldMesh.position.set(
        0,
        this.pose.pelvisY + 0.56 * this.bodyScale.height,
        0.34 * this.bodyScale.depth,
      );
      const su = this.shieldMat.uniforms;
      su.uTime.value = t;
      su.uOpacity.value = guardFlashOpacity;
      su.uShieldIntegrity.value = state.shieldRatio;
      su.uHitFlash.value = isParryGlow
        ? this.localShieldHit
        : Math.min(0.35, this.localShieldHit * 0.35);
      su.uParryFlash.value = this.localParryFlash;
    }

    this.root.updateMatrixWorld(true);
  }

  public getSocketWorldPos(socket: MechaSocketName, out: THREE.Vector3): THREE.Vector3 {
    const obj = this.bones.sockets[socket];
    if (!obj) return out.copy(this.root.position);
    return obj.getWorldPosition(out);
  }

  /** 受击反馈：0.065s 钢铁物理微震，绝不刷白机身 */
  public triggerHitFlash(intensity = 1.0): void {
    const clamped = Math.min(1.0, Math.max(0.2, intensity));
    this.recoilJitterTime = 0.065;
    this.recoilJitterStrength = Math.max(this.recoilJitterStrength, clamped);
    this.localHitFlash = Math.min(0.55, Math.max(this.localHitFlash, clamped * 0.45));
  }

  public triggerShieldHit(worldDir: THREE.Vector3, isParry = false): void {
    this.tmpVec.copy(worldDir);
    if (this.tmpVec.lengthSq() < 1e-5) {
      this.tmpVec.set(0, 0, 1);
    } else {
      this.tmpVec.normalize();
    }
    this.root.getWorldQuaternion(this.tmpQuat).invert();
    this.tmpLocalDir.copy(this.tmpVec).applyQuaternion(this.tmpQuat).normalize();
    (this.shieldMat.uniforms.uHitDir.value as THREE.Vector3).copy(this.tmpLocalDir);

    this.localShieldHit = 1.0;
    if (isParry) {
      this.localParryFlash = 1.0;
    }
  }

  public setOverdrive(active: boolean): void {
    this.overdriveOverride = active;
  }

  public reset(): void {
    this.elapsedTime = 0;
    this.localHitFlash = 0;
    this.recoilJitterTime = 0;
    this.recoilJitterStrength = 0;
    this.localShieldHit = 0;
    this.localParryFlash = 0;
    this.overdriveOverride = false;
    this.currentThrust = 0.0;
    this.lastAction = 'idle';
    this.lastPoseId = 'idle_stance';
    this.shieldMesh.visible = false;
    this.curWingFlare = 0;
    this.curBladeDrawX = -0.24;
    this.curBladeDrawZ = 0;
    this.curBunkerExt = 0;
    this.curClawSpread = 0;

    if (this.wingLeftGroup && this.wingRightGroup) {
      const baseSweep = this.def.assembly.spineStyle === 'thruster_fins' ? 0.34 : 0.52;
      this.wingLeftGroup.rotation.set(0, baseSweep, 0);
      this.wingRightGroup.rotation.set(0, -baseSweep, 0);
    }
    if (this.bladeGroup) {
      this.bladeGroup.rotation.set(-0.24, 0, 0);
    }
    if (this.sayaGroup) {
      this.sayaGroup.rotation.set(this.sayaBaseRotX, -0.18, 0);
    }
    if (this.bunkerSpikeGroup) {
      this.bunkerSpikeGroup.position.y = 0;
    }
    for (let i = 0; i < this.clawFingerGroups.length; i++) {
      this.clawFingerGroups[i].rotation.z = 0;
    }
    for (let cIdx = 0; cIdx < this.capeTailChains.length; cIdx++) {
      const chain = this.capeTailChains[cIdx];
      const sideSign = cIdx === 0 ? -1 : 1;
      for (let s = 0; s < chain.length; s++) {
        const restZ = s === 0 ? 0.48 : s === 1 ? 0.22 : s === 2 ? -0.24 : -0.14;
        const restX = s === 0 ? 0.30 : s === 1 ? 0.16 : s === 2 ? -0.14 : 0.12;
        if (s === 0) {
          chain[s].rotation.set(restX, sideSign * 0.20, sideSign * restZ);
        } else {
          chain[s].rotation.set(restX, 0, sideSign * restZ);
        }
      }
    }

    const base = createCombatStancePose();
    base.pelvisY *= this.bodyScale.height;
    Object.assign(this.pose, base);

    const b = this.bones;
    b.pelvis.position.y = this.pose.pelvisY;
    b.pelvis.rotation.set(this.pose.pelvisPitch, this.pose.pelvisYaw, this.pose.pelvisRoll);
    b.torso.rotation.set(this.pose.torsoPitch, this.pose.torsoYaw, this.pose.torsoRoll);
    b.head.rotation.set(this.pose.headPitch, 0, this.pose.headRoll);

    b.rightShoulder.rotation.set(this.pose.rShX, this.pose.rShY, this.pose.rShZ);
    b.rightForearm.rotation.set(this.pose.rElX, this.pose.rElY, 0);
    b.rightFist.rotation.set(this.pose.rFistX, 0, 0);

    b.leftShoulder.rotation.set(this.pose.lShX, this.pose.lShY, this.pose.lShZ);
    b.leftForearm.rotation.set(this.pose.lElX, this.pose.lElY, 0);
    b.leftFist.rotation.set(this.pose.lFistX, 0, 0);

    b.leftHip.rotation.set(this.pose.lLegX, 0, this.pose.lLegZ);
    b.leftKnee.rotation.set(this.pose.lKneeX, 0, 0);
    b.leftAnkle.rotation.set(this.pose.lAnkleX, 0, 0);

    b.rightHip.rotation.set(this.pose.rLegX, 0, this.pose.rLegZ);
    b.rightKnee.rotation.set(this.pose.rKneeX, 0, 0);
    b.rightAnkle.rotation.set(this.pose.rAnkleX, 0, 0);

    this.thrusterMat.uniforms.uThrust.value = 0.0;
    for (let i = 0; i < this.thrusterFlames.length; i++) {
      this.thrusterFlames[i].visible = false;
    }

    this.materials.updateVisualState({
      hitFlash: 0,
      overdrive: false,
      phaseTwo: false,
      overclocked: false,
      chargeRatio: 0,
      fistChargeGlow: 0,
      phaseShiftAlpha: 1,
      isKo: false,
      time: 0,
    });
    this.root.updateMatrixWorld(true);
  }

  public dispose(): void {
    for (const g of this.geometries) g.dispose();
    this.materials.dispose();
    for (const m of this.extraMaterials) m.dispose();
  }
}

export function createMechaRig(
  idOrDef: MechaId | MechaDef,
  textures: ProceduralTexturePack,
): IMechaRig {
  return new MechaRig(idOrDef, textures);
}

/**
 * Aligns the defender's guarding glove and attacker's incoming glove for same-frame perfect-parry
 * surface contact and returns the camera-visible world-space contact midpoint.
 * Falls back safely to the defender's guarding socket for bone-less headless QA mock rigs.
 */
export function alignParryContact(
  defenderRig: IMechaRig,
  attackerRig: IMechaRig,
  params: ParryContactParams,
  outContact?: THREE.Vector3,
): THREE.Vector3 {
  const out = outContact ?? new THREE.Vector3();
  if (defenderRig instanceof MechaRig && attackerRig instanceof MechaRig) {
    return defenderRig.alignParryContact(attackerRig, params, out);
  }
  if (defenderRig && typeof defenderRig.getSocketWorldPos === 'function') {
    return defenderRig.getSocketWorldPos(params.guardHand, out);
  }
  return out.set(0, 0, 0);
}
