/**
 * v4.0《IRON CLASH // 赛博楼顶机甲对拳》—— 流线仿生格斗机甲工厂 × 15 关节功夫拳脚骨骼动画器
 * - `ronin`    → OBSIDIAN PHANTOM（黑金暗影格斗机）：哑光碳黑流线仿生甲 + 炭灰肌束 + 拉丝暗金边饰 + 双后掠锐角头盔 + 重装指节铁拳
 * - `valkyrie` → PEARL STRIKER（珍珠白/紫纹女武神）：光滑珍珠白流线仿生甲 + 深炭黑肌纤维关节 + 封闭黑玻璃航空面罩 + 电浆紫罗兰关节纹与重装拳套
 *
 * 核心美术标准：
 * 1. 彻底告别方块积木高达、大翅膀、大炮、长刀与泡泡护盾球！全部采用光滑回转曲面 + 多段流线椭圆放样 + 双曲厚壁甲片打造 ~3.8m 健美仿生人形。
 * 2. 五大实体材质恒定零自发光 (emissiveIntensity === 0.0)，仅双拳护指与小臂能量导管的 `fistGlowMat` 随 `state.fistChargeGlow` 燃起紫电/炽金拳锋！
 * 3. `shieldMesh` 彻底废除大泡泡球，仅在格挡受击/弹反瞬间于交叉双小臂前方 0.55m 闪出极小面积的硬派偏转弧光。
 * 4. 极度克制微喷口尾焰：平时 uThrust === 0.0 完全隐藏，仅冲刺/高跃/爆裂冲拳瞬间短暂喷出极细流线气焰（硬帽 <= 1.38）。
 * 5. 完整 15 关节武术/MMA/拳击实战动画，原生支持 `airHeight` 腾空、`fist_clash`、`spin_kick`、`aerial_slam`、`skid_knockback` 等全套动作！
 */

import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type {
  ActionState,
  IMechaRig,
  MechaId,
  MechaRenderState,
  MechaSocketName,
} from '../types/game';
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

/** 单骨骼刚体零件收集器：同骨骼同材质自动 mergeGeometries 合批（完整保留平滑法线） */
class PartCollector {
  private readonly buckets = new Map<MaterialSlot, THREE.BufferGeometry[]>();

  public add(
    slot: MaterialSlot,
    geo: THREE.BufferGeometry,
    pos?: [number, number, number],
    rot?: [number, number, number],
    scale?: [number, number, number],
  ): void {
    const g = normalizeGeometry(geo);
    if (scale) g.scale(scale[0], scale[1], scale[2]);
    if (rot) {
      const m = new THREE.Matrix4().makeRotationFromEuler(
        new THREE.Euler(rot[0], rot[1], rot[2], 'XYZ'),
      );
      g.applyMatrix4(m);
    }
    if (pos) g.translate(pos[0], pos[1], pos[2]);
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
      parent.add(mesh);
    }
    this.buckets.clear();
  }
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
    // 左前脚微屈踏地，右后脚自然蹬地贴合甲板
    lLegX: -0.32,
    lLegZ: 0.14,
    lKneeX: 0.48,
    lAnkleX: -0.16,
    rLegX: 0.16,
    rLegZ: -0.14,
    rKneeX: 0.16,
    rAnkleX: -0.24,
  };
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

  private elapsedTime = 0;
  private localHitFlash = 0;
  private recoilJitterTime = 0;
  private recoilJitterStrength = 0;
  private localShieldHit = 0;
  private localParryFlash = 0;
  private overdriveOverride = false;
  private currentThrust = 0.0;
  private lastAction: ActionState = 'idle';
  private koPostImpactTime = 0;

  private readonly tmpVec = new THREE.Vector3();
  private readonly tmpLocalDir = new THREE.Vector3();
  private readonly tmpQuat = new THREE.Quaternion();
  private readonly clashGoal = new THREE.Vector3();
  private readonly clashElbow = new THREE.Vector3();
  private readonly clashAxis = new THREE.Vector3();
  private readonly pose: PoseTarget = createCombatStancePose();

  constructor(id: MechaId, textures: ProceduralTexturePack) {
    this.id = id;
    this.root.name = `Mecha_${id}`;

    this.materials = createMechaMaterialSet(id, textures);

    this.thrusterMat = createThrusterFlameMaterial(
      this.materials.colors.flameCoreHex,
      this.materials.colors.flameEdgeHex,
    );
    this.extraMaterials.push(this.thrusterMat);

    this.bones = this.buildBionicFighterSkeleton();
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

    // 彻底取消大泡泡护盾球！仅构建一块极小曲弧冲击闪光片，置于交叉双小臂前方 0.55m，平时隐藏！
    const arcGeo = new THREE.CylinderGeometry(
      0.56,
      0.56,
      0.58,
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
    this.shieldMesh.position.set(0, 2.38, 0.34);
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
  ): void {
    const geo = createThrusterFlameGeometry(radius, length);
    this.geometries.push(geo);
    const flame = new THREE.Mesh(geo, this.thrusterMat);
    flame.position.set(pos[0], pos[1], pos[2]);
    flame.rotation.set(rot[0], rot[1], rot[2]);
    flame.visible = false;
    flame.renderOrder = 9;
    parent.add(flame);
    this.thrusterFlames.push(flame);
  }

  /** 铸造 1:1 对标参考视频的流线仿生格斗机甲（~3.8m 健美人形，零直角方块、零大翅膀、零大炮长刀） */
  private buildBionicFighterSkeleton(): MechaBones {
    const isRonin = this.id === 'ronin';

    const pelvis = new THREE.Group();
    pelvis.position.set(0, 1.82, 0);
    this.root.add(pelvis);

    const torso = new THREE.Group();
    torso.position.set(0, 0.24, 0);
    pelvis.add(torso);

    const head = new THREE.Group();
    head.position.set(0, 1.12, 0.03);
    torso.add(head);

    // 宽肩倒三角健美比例（肩枢轴距 ±0.54m）
    const rightShoulder = new THREE.Group();
    rightShoulder.position.set(-0.54, 0.94, 0.0);
    torso.add(rightShoulder);

    const rightForearm = new THREE.Group();
    rightForearm.position.set(0, -0.64, 0.0);
    rightShoulder.add(rightForearm);

    const rightFist = new THREE.Group();
    rightFist.position.set(0, -0.58, 0.02);
    rightForearm.add(rightFist);

    const leftShoulder = new THREE.Group();
    leftShoulder.position.set(0.54, 0.94, 0.0);
    torso.add(leftShoulder);

    const leftForearm = new THREE.Group();
    leftForearm.position.set(0, -0.64, 0.0);
    leftShoulder.add(leftForearm);

    const leftFist = new THREE.Group();
    leftFist.position.set(0, -0.58, 0.02);
    leftForearm.add(leftFist);

    // 修长流线格斗双腿（总腿长 1.95m，直立时脚底精确贴合 Y=0）
    const leftHip = new THREE.Group();
    leftHip.position.set(0.22, -0.06, 0.0);
    pelvis.add(leftHip);

    const leftKnee = new THREE.Group();
    leftKnee.position.set(0, -0.90, 0.0);
    leftHip.add(leftKnee);

    const leftAnkle = new THREE.Group();
    leftAnkle.position.set(0, -0.84, 0.0);
    leftKnee.add(leftAnkle);

    const rightHip = new THREE.Group();
    rightHip.position.set(-0.22, -0.06, 0.0);
    pelvis.add(rightHip);

    const rightKnee = new THREE.Group();
    rightKnee.position.set(0, -0.90, 0.0);
    rightHip.add(rightKnee);

    const rightAnkle = new THREE.Group();
    rightAnkle.position.set(0, -0.84, 0.0);
    rightKnee.add(rightAnkle);

    // =========================================================================
    // (A) 仿生骨盆 & 紧致格斗胯甲 (Pelvis) — 零臃肿高达裙甲，修长干练！
    // =========================================================================
    {
      const c = new PartCollector();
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

      // 左右紧致流线胯侧弧形护片 + 极细金属饰条
      for (const sx of [-1, 1]) {
        const startA = sx > 0 ? -Math.PI * 0.16 : Math.PI * 0.84;
        const endA = sx > 0 ? Math.PI * 0.16 : Math.PI * 1.16;
        c.add(
          isRonin ? 'primary' : 'accent',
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
        // 髋关节球窝金属枢轴
        c.add('silver', createSculptedSphere(0.11, 0.11, 0.11, 12, 10), [sx * 0.22, -0.06, 0]);
        // 腰侧极细边饰（Ronin 暗金 / Valkyrie 紫罗兰光缝）
        c.add(
          isRonin ? 'accent' : 'coreEmissive',
          createRoundedStrip(0.025, 0.18, 0.06, 0.008),
          [sx * 0.35, 0.11, 0.06],
          [0.12, 0, sx * -0.18],
        );
      }

      // 骨盆腰带中扣（Ronin 暗金 V 扣 / Valkyrie 钛银流线扣）
      c.add(
        isRonin ? 'accent' : 'primary',
        createRoundedStrip(0.16, 0.085, 0.055, 0.02),
        [0, 0.15, 0.235],
        [-0.12, 0, 0],
      );

      c.buildInto(pelvis, this.materials, SHADOW_SLOTS, this.geometries);
    }

    // =========================================================================
    // (B) 倒三角健美仿生胸背 & 收束肌束腰腹 (Torso)
    // =========================================================================
    {
      const c = new PartCollector();

      // 1. 仿生机械肌束核心躯干（细腰 -> 健美背阔肌 -> 宽阔胸廓 -> 强壮斜方肌）
      c.add(
        'frame',
        createBionicLoft(
          [
            { y: 0.0, rx: 0.26, rz: 0.18 },
            { y: 0.18, rx: 0.24, rz: 0.175, frontScale: 1.05, backScale: 1.02 }, // 紧致收腰
            { y: 0.42, rx: 0.32, rz: 0.22, frontScale: 1.12, backScale: 1.08 },  // 肋廓扩张
            { y: 0.68, rx: 0.44, rz: 0.27, frontScale: 1.18, backScale: 1.14 },  // 饱满胸背
            { y: 0.94, rx: 0.49, rz: 0.26, frontScale: 1.12, backScale: 1.10 },  // 宽肩倒三角
            { y: 1.08, rx: 0.34, rz: 0.20, frontScale: 1.02, backScale: 1.06 },  // 斜方肌收束
            { y: 1.15, rx: 0.15, rz: 0.14 },                                     // 颈根
          ],
          20,
        ),
      );

      // 2. 左右对称雕塑感分段胸肌外甲（贴合胸廓弧度，中间留出深邃胸骨暗缝）
      for (const sx of [-1, 1]) {
        const pStart = sx > 0 ? Math.PI * 0.10 : Math.PI * 0.56;
        const pEnd = sx > 0 ? Math.PI * 0.44 : Math.PI * 0.90;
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

        // 锁骨与肩胛流线弧脊（Ronin 拉丝暗金饰条 / Valkyrie 珍珠白斜方甲+电紫细缝）
        c.add(
          isRonin ? 'accent' : 'primary',
          createSweptHorn(
            [
              [sx * 0.08, 0.98, 0.24],
              [sx * 0.28, 1.02, 0.21],
              [sx * 0.46, 0.98, 0.08],
            ],
            [0.022, 0.028, 0.020],
            10,
            8,
          ),
        );

        // 胸肌下缘 / 肋骨极细光缝或暗金边饰
        c.add(
          isRonin ? 'accent' : 'coreEmissive',
          createSweptHorn(
            [
              [sx * 0.06, 0.56, 0.32],
              [sx * 0.24, 0.52, 0.27],
              [sx * 0.40, 0.60, 0.15],
            ],
            [0.011, 0.013, 0.009],
            8,
            6,
          ),
        );

        // 背部雕塑感肩胛甲片（无臃肿大背包、无翅膀！干练如猎豹背部）
        const bStart = sx > 0 ? Math.PI * 1.56 : Math.PI * 1.08;
        const bEnd = sx > 0 ? Math.PI * 1.92 : Math.PI * 1.44;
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

        // 背部极细微喷口金属槽（仅冲刺/高跃瞬间喷出极细流线气焰）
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
          [sx * 0.20, 0.80, -0.32],
          [0.42, 0, sx * 0.14],
        );
        this.attachMicroThruster(
          torso,
          [sx * 0.20, 0.74, -0.34],
          [0.42, 0, sx * 0.14],
          0.042,
          0.66,
        );
      }

      // 3. 中央胸骨极细核心线槽（克制精致，绝不大面积发光）
      c.add(
        isRonin ? 'coreEmissive' : 'coreEmissive',
        createRoundedStrip(0.022, 0.22, 0.032, 0.008),
        [0, 0.76, 0.335],
        [-0.08, 0, 0],
      );

      // 4. 分段仿生腹肌弧形装甲片（3 段流线叠甲，两侧露出深炭黑机械肌束，1:1 对标参考视频！）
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

      // 5. 仿生脊椎骨节（背部中轴精雕，Ronin 暗金脊节 / Valkyrie 钛银+紫罗兰微光）
      for (let v = 0; v < 5; v++) {
        const y = 0.18 + v * 0.16;
        const z = -0.21 - Math.sin((v / 4) * Math.PI) * 0.08;
        c.add(
          isRonin ? 'accent' : 'silver',
          createSculptedSphere(0.045, 0.052, 0.045, 10, 8),
          [0, y, z],
        );
      }
      if (!isRonin) {
        c.add(
          'coreEmissive',
          createRoundedStrip(0.016, 0.52, 0.022, 0.006),
          [0, 0.56, -0.285],
        );
      }

      // 6. 高领颈部保护环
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

      c.buildInto(torso, this.materials, SHADOW_SLOTS, this.geometries);
    }

    // =========================================================================
    // (C) 雕塑感仿生格斗头雕 (Head) — 1:1 复刻参考视频！
    //   - Ronin: 暗影武士/黑豹流线碳黑头盔 + 尖锐后掠双角 + 暗金额纹 + 锐利琥珀金眼缝
    //   - Valkyrie: 光滑圆润珍珠白封闭航空头盔 + 深黑曲面玻璃面罩 + 极细冰蓝/紫罗兰眼纹
    // =========================================================================
    {
      const c = new PartCollector();

      // 机械仿生颈肌柱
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

      if (isRonin) {
        // ---- OBSIDIAN PHANTOM 黑金暗影头盔 ----
        // 流线后掠碳黑颅壳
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
        // 深黑面甲内槽
        c.add('visorGlass', createSculptedSphere(0.142, 0.11, 0.14, 14, 10), [0, 0.27, 0.10]);
        // 凌厉下颌碳黑面罩 + 暗金下颌脊线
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

        // 锐利倒八字琥珀金目镜缝（左右双锐眼）
        for (const sx of [-1, 1]) {
          c.add(
            'coreEmissive',
            createRoundedStrip(0.088, 0.018, 0.022, 0.006),
            [sx * 0.066, 0.295, 0.218],
            [-0.08, sx * -0.34, sx * 0.22],
          );
          // 压眉暗金饰线
          c.add(
            'accent',
            createSweptHorn(
              [
                [0, 0.325, 0.232],
                [sx * 0.09, 0.345, 0.205],
                [sx * 0.165, 0.335, 0.08],
              ],
              [0.012, 0.015, 0.010],
              8,
              6,
            ),
          );
          // 标志性尖锐后掠双角（参考视频黑金暗影机最抢眼剪影！）
          c.add(
            'primary',
            createSweptHorn(
              [
                [sx * 0.115, 0.36, 0.08],
                [sx * 0.175, 0.45, -0.06],
                [sx * 0.225, 0.56, -0.24],
                [sx * 0.245, 0.64, -0.38],
              ],
              [0.042, 0.032, 0.020, 0.004],
              14,
              8,
            ),
          );
          // 双角前缘拉丝暗金锋刃饰条
          c.add(
            'accent',
            createSweptHorn(
              [
                [sx * 0.112, 0.375, 0.105],
                [sx * 0.172, 0.468, -0.04],
                [sx * 0.222, 0.578, -0.22],
              ],
              [0.011, 0.012, 0.005],
              10,
              6,
            ),
          );
          // 脸颊流线碳黑护鳃
          c.add(
            'accent',
            createSweptHorn(
              [
                [sx * 0.155, 0.24, 0.10],
                [sx * 0.175, 0.26, -0.04],
                [sx * 0.145, 0.29, -0.16],
              ],
              [0.016, 0.018, 0.008],
              8,
              6,
            ),
          );
        }
        // 头顶中脊暗金冠线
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
      } else {
        // ---- PEARL STRIKER 珍珠白封闭航空头盔 ----
        // 圆润光滑流线珍珠白主头盔壳（精准复刻参考视频珍珠白女武神光滑未来感头盔！）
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
        // 大面积光滑深黑曲面玻璃面罩（无缝镶嵌在珍珠白头盔前脸！）
        c.add(
          'visorGlass',
          createSculptedSphere(0.156, 0.132, 0.155, 20, 14),
          [0, 0.285, 0.092],
          [0.08, 0, 0],
        );
        // 下巴精致珍珠白流线护颌缘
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
        // 黑玻璃面罩内部：极细冰蓝/电紫未来感眼纹光带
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
        // 两侧精致圆形航空耳罩 + 电浆紫罗兰细环纹
        for (const sx of [-1, 1]) {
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
            [sx * 0.165, 0.29, -0.01],
            [0, 0, sx * -Math.PI * 0.5],
          );
          c.add(
            'coreEmissive',
            new THREE.TorusGeometry(0.040, 0.007, 6, 16),
            [sx * 0.192, 0.29, -0.01],
            [0, Math.PI * 0.5, 0],
          );
        }
      }

      c.buildInto(head, this.materials, SHADOW_SLOTS, this.geometries);
    }

    // =========================================================================
    // (D) 左右流线仿生双臂 + 重装格斗铁拳 (Shoulders / Forearms / Fists)
    // =========================================================================
    const buildBionicArm = (
      side: 'right' | 'left',
      shoulder: THREE.Group,
      forearm: THREE.Group,
      fist: THREE.Group,
    ) => {
      const sx = side === 'left' ? 1 : -1;

      // --- 1. 肩部与上臂 (圆弧流线三角肌甲 + 仿生肱二头肌纤维) ---
      {
        const c = new PartCollector();
        // 肩关节暗色球窝 + 金属枢轴环
        c.add('frame', createSculptedSphere(0.145, 0.145, 0.145, 14, 12), [0, 0, 0]);
        c.add(
          isRonin ? 'accent' : 'coreEmissive',
          new THREE.TorusGeometry(0.138, 0.010, 6, 18),
          [sx * -0.05, 0.0, 0],
          [0, Math.PI * 0.5, 0],
        );

        // 圆弧雕塑感三角肌肩甲（双层流线贴合，绝不是大号方块！）
        const shStart = sx > 0 ? -Math.PI * 0.34 : Math.PI * 0.66;
        const shEnd = sx > 0 ? Math.PI * 0.34 : Math.PI * 1.34;
        c.add(
          'primary',
          createThickArcShell(
            [
              { y: -0.22, rx: 0.165, rz: 0.155 },
              { y: -0.04, rx: 0.205, rz: 0.185 },
              { y: 0.12, rx: 0.175, rz: 0.160 },
              { y: 0.19, rx: 0.095, rz: 0.095, ox: sx * -0.04 },
            ],
            shStart,
            shEnd,
            0.042,
            12,
          ),
        );
        // 肩甲下缘拉丝暗金 / 紫罗兰流线细饰
        c.add(
          isRonin ? 'accent' : 'coreEmissive',
          createSweptHorn(
            [
              [sx * 0.15, -0.17, 0.12],
              [sx * 0.21, -0.19, 0.0],
              [sx * 0.15, -0.17, -0.12],
            ],
            [0.010, 0.013, 0.010],
            8,
            6,
          ),
        );

        // 仿生上臂肌纤维（饱满肱二头/三头肌自然收束至肘部）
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
        // 上臂外侧流线装甲贴片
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
        // 肘关节双轴金属枢纽
        c.add(
          'silver',
          new THREE.CylinderGeometry(0.082, 0.082, 0.19, 12),
          [0, -0.64, 0],
          [0, 0, Math.PI * 0.5],
        );

        c.buildInto(shoulder, this.materials, SHADOW_SLOTS, this.geometries);
      }

      // --- 2. 前臂重装格斗护腕 + 专属蓄能导管 (`fistGlowMat`) ---
      {
        const c = new PartCollector();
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
        // 流线空气动力学重装前臂护甲（上厚下收，格挡格斗极具厚重感）
        c.add(
          'primary',
          createBionicLoft(
            [
              { y: -0.54, rx: 0.108, rz: 0.114, oz: -0.01 },
              { y: -0.32, rx: 0.148, rz: 0.156, frontScale: 1.05, backScale: 1.18 },
              { y: -0.10, rx: 0.154, rz: 0.162, backScale: 1.24 },
              { y: 0.04, rx: 0.105, rz: 0.125, oz: -0.04 }, // 肘尖流线护盾突刺
            ],
            16,
          ),
        );
        // 格挡外侧强化臂脊（Ronin 拉丝暗金护臂脊 / Valkyrie 钛银流线臂甲）
        c.add(
          isRonin ? 'accent' : 'accent',
          createSweptHorn(
            [
              [sx * 0.135, -0.04, -0.06],
              [sx * 0.158, -0.26, -0.04],
              [sx * 0.122, -0.50, -0.01],
            ],
            [0.022, 0.028, 0.018],
            10,
            6,
          ),
        );
        // 专属小臂能量导管（仅用 fistGlowMat：平时暗金属，拳锋蓄能时流淌紫电/炽金！）
        c.add(
          'fistGlowMat',
          createSweptHorn(
            [
              [sx * 0.115, -0.12, 0.065],
              [sx * 0.132, -0.32, 0.075],
              [sx * 0.098, -0.53, 0.062],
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
              [sx * 0.055, -0.18, -0.155],
              [sx * 0.062, -0.36, -0.148],
              [sx * 0.048, -0.53, -0.105],
            ],
            [0.013, 0.016, 0.015],
            10,
            6,
          ),
        );

        c.buildInto(forearm, this.materials, SHADOW_SLOTS, this.geometries);
      }

      // --- 3. 重装指节格斗铁拳 (`fistGlowMat` 蓄能护指) ---
      {
        const c = new PartCollector();
        // 腕部球形强力关节
        c.add('silver', createSculptedSphere(0.078, 0.070, 0.078, 12, 10), [0, 0, 0]);
        // 饱满重装拳背与拳掌核（握紧的重拳轮廓）
        c.add(
          'primary',
          createBionicLoft(
            [
              { y: -0.20, rx: 0.092, rz: 0.108, oz: 0.01 },
              { y: -0.13, rx: 0.118, rz: 0.132, oz: 0.015, frontScale: 1.15 },
              { y: -0.05, rx: 0.112, rz: 0.120, oz: 0.01 },
              { y: 0.01, rx: 0.088, rz: 0.095 },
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
            [sx * -0.035, -0.155, zOff + 0.03],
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
          [sx * -0.075, -0.02, 0.075],
          [0.45, 0, sx * 0.42],
        );

        // 重装指节铁拳护手 + 拳锋能量护指（使用 `fistGlowMat`：蓄力/对拳/大招瞬间燃爆！）
        c.add(
          'fistGlowMat',
          createRoundedStrip(0.165, 0.078, 0.068, 0.024),
          [sx * 0.022, -0.155, 0.088],
          [0.14, sx * 0.12, 0],
        );
        // 4 枚凸起撞击指节铆钉（对拳正面打击点！）
        for (let k = 0; k < 4; k++) {
          const kx = sx * (-0.042 + k * 0.032);
          c.add(
            'fistGlowMat',
            createSculptedSphere(0.024, 0.028, 0.026, 8, 8),
            [kx, -0.185, 0.072],
          );
        }
        // 拳背能量核纹
        c.add(
          'fistGlowMat',
          createRoundedStrip(0.062, 0.105, 0.026, 0.012),
          [sx * 0.095, -0.095, 0.015],
          [0, Math.PI * 0.5, 0],
        );
        // 暗金/钛银腕环
        c.add(
          isRonin ? 'accent' : 'silver',
          new THREE.TorusGeometry(0.098, 0.014, 8, 16),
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
      const sx = side === 'left' ? 1 : -1;

      // --- 1. 健美流线大腿 (股四头肌外甲 + 炭黑内侧肌束) ---
      {
        const c = new PartCollector();
        // 大腿机械肌束核心
        c.add(
          'frame',
          createBionicLoft(
            [
              { y: -0.90, rx: 0.115, rz: 0.125 },
              { y: -0.64, rx: 0.155, rz: 0.175, frontScale: 1.12, backScale: 1.06 },
              { y: -0.32, rx: 0.185, rz: 0.205, frontScale: 1.15, backScale: 1.10 },
              { y: -0.06, rx: 0.165, rz: 0.175 },
            ],
            16,
          ),
        );
        // 前外侧雕塑流线大腿装甲壳（圆润曲面，彻底告别方形大柱腿）
        const thStart = sx > 0 ? -Math.PI * 0.25 : Math.PI * 0.42;
        const thEnd = sx > 0 ? Math.PI * 0.58 : Math.PI * 1.25;
        c.add(
          'primary',
          createThickArcShell(
            [
              { y: -0.82, rx: 0.135, rz: 0.145, frontScale: 1.15 },
              { y: -0.52, rx: 0.188, rz: 0.205, frontScale: 1.18 },
              { y: -0.22, rx: 0.208, rz: 0.222, frontScale: 1.15 },
              { y: -0.06, rx: 0.175, rz: 0.185 },
            ],
            thStart,
            thEnd,
            0.044,
            12,
          ),
        );
        // 大腿后侧流线护肌片
        const tbStart = sx > 0 ? Math.PI * 1.25 : Math.PI * 1.18;
        const tbEnd = sx > 0 ? Math.PI * 1.82 : Math.PI * 1.75;
        c.add(
          'primary',
          createThickArcShell(
            [
              { y: -0.76, rx: 0.130, rz: 0.140, backScale: 1.14 },
              { y: -0.44, rx: 0.175, rz: 0.195, backScale: 1.16 },
              { y: -0.18, rx: 0.185, rz: 0.200, backScale: 1.12 },
            ],
            tbStart,
            tbEnd,
            0.036,
            10,
          ),
        );
        // 大腿外侧极细装饰线条（Ronin 暗金修身线 / Valkyrie 电浆紫罗兰细光条）
        c.add(
          isRonin ? 'accent' : 'coreEmissive',
          createSweptHorn(
            [
              [sx * 0.205, -0.16, 0.04],
              [sx * 0.202, -0.46, 0.06],
              [sx * 0.148, -0.78, 0.04],
            ],
            [0.012, 0.015, 0.010],
            10,
            6,
          ),
        );
        // 膝关节双轴精密金属枢轴
        c.add(
          'silver',
          new THREE.CylinderGeometry(0.095, 0.095, 0.22, 14),
          [0, -0.90, 0],
          [0, 0, Math.PI * 0.5],
        );

        c.buildInto(hip, this.materials, SHADOW_SLOTS, this.geometries);
      }

      // --- 2. 凌厉流线小腿 & 雕塑护膝 (Knee -> Shin -> Calf) ---
      {
        const c = new PartCollector();
        // 小腿仿生肌骨核心（腓肠肌饱满，脚踝精致收细）
        c.add(
          'frame',
          createBionicLoft(
            [
              { y: -0.84, rx: 0.082, rz: 0.090 },
              { y: -0.62, rx: 0.105, rz: 0.125, backScale: 1.15 },
              { y: -0.34, rx: 0.135, rz: 0.162, frontScale: 1.05, backScale: 1.28 },
              { y: -0.12, rx: 0.125, rz: 0.142, backScale: 1.12 },
              { y: 0.0, rx: 0.105, rz: 0.115 },
            ],
            16,
          ),
        );
        // 飞踢破空流线护膝盾（前倾流线曲面）
        c.add(
          'primary',
          createThickArcShell(
            [
              { y: -0.14, rx: 0.132, rz: 0.155, frontScale: 1.24 },
              { y: 0.02, rx: 0.138, rz: 0.165, frontScale: 1.32 },
              { y: 0.14, rx: 0.095, rz: 0.135, frontScale: 1.26 },
            ],
            Math.PI * 0.22,
            Math.PI * 0.78,
            0.044,
            10,
          ),
        );
        c.add(
          isRonin ? 'accent' : 'coreEmissive',
          createRoundedStrip(0.024, 0.14, 0.032, 0.008),
          [0, 0.03, 0.228],
          [-0.14, 0, 0],
        );

        // 流线护胫前甲 + 饱满腓肠肌后甲
        c.add(
          'primary',
          createThickArcShell(
            [
              { y: -0.78, rx: 0.095, rz: 0.108, frontScale: 1.16 },
              { y: -0.48, rx: 0.135, rz: 0.155, frontScale: 1.22 },
              { y: -0.16, rx: 0.145, rz: 0.162, frontScale: 1.20 },
            ],
            Math.PI * 0.16,
            Math.PI * 0.84,
            0.042,
            12,
          ),
        );
        c.add(
          'primary',
          createThickArcShell(
            [
              { y: -0.72, rx: 0.098, rz: 0.112, backScale: 1.22 },
              { y: -0.34, rx: 0.152, rz: 0.178, backScale: 1.34 },
              { y: -0.12, rx: 0.135, rz: 0.152, backScale: 1.18 },
            ],
            Math.PI * 1.16,
            Math.PI * 1.84,
            0.040,
            12,
          ),
        );
        // 脚踝球窝金属关节
        c.add('silver', createSculptedSphere(0.082, 0.078, 0.088, 12, 10), [0, -0.84, 0]);

        c.buildInto(knee, this.materials, SHADOW_SLOTS, this.geometries);
      }

      // --- 3. 流线仿生格斗战靴 + 脚跟极细微喷口 (Ankle / Boot) ---
      {
        const c = new PartCollector();
        // 战靴脚背流线主壳（前伸至 +0.30m，总高度到底部 -0.15m 精确踩地）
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
        // 防滑暗色橡胶/碳纤维靴底（Y = -0.15m 贴地）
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
        // 脚踝两侧流线护踝圆片
        c.add(
          isRonin ? 'accent' : 'silver',
          new THREE.CylinderGeometry(0.052, 0.052, 0.20, 12),
          [0, -0.02, 0],
          [0, 0, Math.PI * 0.5],
        );
        // 后跟微喷口导流槽（仅腾空跃击/冲刺瞬间喷出极细气焰）
        c.add('silver', createSculptedSphere(0.048, 0.042, 0.062, 10, 8), [0, -0.06, -0.14]);
        this.attachMicroThruster(ankle, [0, -0.07, -0.18], [0.85, 0, 0], 0.036, 0.52);

        c.buildInto(ankle, this.materials, SHADOW_SLOTS, this.geometries);
      }
    };

    buildBionicLeg('left', leftHip, leftKnee, leftAnkle);
    buildBionicLeg('right', rightHip, rightKnee, rightAnkle);

    // =========================================================================
    // (F) 精准挂点锚点（双拳锋精确供火花/蓄能电弧/对拳冲击定位）
    // =========================================================================
    const rightHandSocket = new THREE.Object3D();
    rightHandSocket.position.set(0, -0.18, 0.10);
    rightFist.add(rightHandSocket);

    const leftHandSocket = new THREE.Object3D();
    leftHandSocket.position.set(0, -0.18, 0.10);
    leftFist.add(leftHandSocket);

    // bladeTip / muzzle 严格映射到右拳锋 / 左拳锋，保证任何旧特效查询零报错
    const bladeTipSocket = new THREE.Object3D();
    bladeTipSocket.position.set(0, -0.20, 0.11);
    rightFist.add(bladeTipSocket);

    const bladeBaseSocket = new THREE.Object3D();
    bladeBaseSocket.position.set(0, -0.48, 0.04);
    rightForearm.add(bladeBaseSocket);

    const muzzleSocket = new THREE.Object3D();
    muzzleSocket.position.set(0, -0.18, 0.11);
    leftFist.add(muzzleSocket);

    const chestSocket = new THREE.Object3D();
    chestSocket.position.set(0, 0.72, 0.34);
    torso.add(chestSocket);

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
    };
  }

  // ===========================================================================
  // 4. 全套功夫 / MMA / 拳击 15 关节骨骼动画解算
  // ===========================================================================

  private computeTargetPose(state: MechaRenderState, t: number): PoseTarget {
    const p = Math.min(1, Math.max(0, state.actionProgress));
    const phaseOff = this.id === 'valkyrie' ? 0 : 1.85;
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

    const act: ActionState = state.action;
    switch (act) {
      case 'idle':
        break;

      case 'move': {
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

        // 动态交替迈腿 + 提膝蹬地
        const amp = 0.68 * speedWeight;
        target.lLegX = -0.18 + stride * amp;
        target.rLegX = -0.18 - stride * amp;
        target.lKneeX = 0.42 + Math.max(0, -strideCos) * 0.78 * speedWeight;
        target.rKneeX = 0.42 + Math.max(0, strideCos) * 0.78 * speedWeight;
        target.lAnkleX = -0.16 + Math.max(0, stride) * 0.24;
        target.rAnkleX = -0.16 + Math.max(0, -stride) * 0.24;

        // 紧握双拳配合跑步高频摆臂
        target.lShX = -0.82 - stride * 0.56 * speedWeight;
        target.lElX = -1.68 + Math.max(0, -stride) * 0.35;
        target.rShX = -0.82 + stride * 0.56 * speedWeight;
        target.rElX = -1.68 + Math.max(0, stride) * 0.35;
        break;
      }

      case 'dash': {
        // 猎豹级低伏极速突进（前倾 35°+，如贴地炮弹爆发冲刺）
        const bank = THREE.MathUtils.clamp(-localSide / 16, -0.42, 0.42);
        target.pelvisY = 1.56;
        target.pelvisPitch = 0.56;
        target.pelvisRoll = bank;
        target.torsoPitch = 0.24;
        target.torsoYaw = -0.22;
        target.headPitch = -0.58; // 抬头死盯敌手！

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

      case 'melee1': {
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
        // 左肩前送：torsoYaw 从 -0.20 急速拧向 -0.78（左肩直冲正前方 +Z）
        target.torsoYaw = THREE.MathUtils.lerp(-0.22 + coil * 0.14, -0.78, snap);

        // 左直刺拳爆发伸直 + 拳面内旋发力
        target.lShX = THREE.MathUtils.lerp(-0.88, -1.58, snap);
        target.lShY = THREE.MathUtils.lerp(-0.20, -0.32, snap);
        target.lShZ = THREE.MathUtils.lerp(-0.14, -0.10, snap);
        target.lElX = THREE.MathUtils.lerp(-1.68, -0.05, snap);
        target.lElY = THREE.MathUtils.lerp(-0.25, -0.85, snap);

        // 右拳死守下巴不露破绽
        target.rShX = -0.64;
        target.rShY = 0.36;
        target.rShZ = 0.20;
        target.rElX = -2.02;

        // 前弓步发力蹬踏
        target.lLegX = THREE.MathUtils.lerp(-0.34, -0.58, snap);
        target.lKneeX = THREE.MathUtils.lerp(0.52, 0.78, snap);
        target.rLegX = THREE.MathUtils.lerp(0.32, 0.54, snap);
        target.rKneeX = THREE.MathUtils.lerp(0.46, 0.30, snap);
        break;
      }

      case 'melee2': {
        // 右拳大弧度重勾拳 Cross / Power Hook：后脚蹬地腰胯爆发旋转 > 65°，右重拳横扫轰向对方面门！
        const windup = p < 0.24 ? easeInOutQuad(p / 0.24) : 1;
        const swing =
          p < 0.24
            ? 0
            : p < 0.66
              ? easeOutExpo((p - 0.24) / 0.42)
              : 1 - easeInOutQuad((p - 0.66) / 0.34) * 0.35;

        target.pelvisY = THREE.MathUtils.lerp(1.74, 1.78, swing);
        target.pelvisPitch = THREE.MathUtils.lerp(0.12, 0.26, swing);
        target.pelvisYaw = THREE.MathUtils.lerp(-0.28 * windup, 0.42, swing);
        // 腰胯爆发拧转超过 65° (-0.64 -> +0.88 rad)
        target.torsoYaw = THREE.MathUtils.lerp(-0.64 * windup, 0.88, swing);
        target.torsoPitch = THREE.MathUtils.lerp(0.10, 0.22, swing);
        target.torsoRoll = THREE.MathUtils.lerp(0.14 * windup, -0.16, swing);

        // 右重勾拳：先大开大合蓄力外展，再横扫砸向敌方面门！
        target.rShX = THREE.MathUtils.lerp(-0.92, -1.52, swing);
        target.rShY = THREE.MathUtils.lerp(-0.88 * windup, 0.96, swing);
        target.rShZ = THREE.MathUtils.lerp(-0.86 * windup, 0.28, swing);
        target.rElX = THREE.MathUtils.lerp(-1.38, -0.74, swing); // 典型重勾拳屈肘发力角
        target.rElY = THREE.MathUtils.lerp(0.25, 0.72, swing);

        // 左拳下沉拉回护肋制造反转力矩
        target.lShX = THREE.MathUtils.lerp(-0.98, 0.24, swing);
        target.lShZ = THREE.MathUtils.lerp(-0.14, 0.38, swing);
        target.lElX = -1.78;

        // 后脚蹬转、重心前压
        target.lLegX = THREE.MathUtils.lerp(-0.36, -0.62, swing);
        target.lKneeX = THREE.MathUtils.lerp(0.56, 0.84, swing);
        target.rLegX = THREE.MathUtils.lerp(0.38, 0.62, swing);
        target.rKneeX = THREE.MathUtils.lerp(0.54, 0.24, swing);
        break;
      }

      case 'melee3': {
        // 下潜爆裂上勾拳 Uppercut：前 28% 深蹲下潜蓄势，随后双腿蹬地爆发轰出冲天上勾重拳！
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

        // 右拳从膝侧极低位如火箭般向上撕裂轰出！
        target.rShX = THREE.MathUtils.lerp(0.34 * crouch, -2.35, launchClamped);
        target.rShY = THREE.MathUtils.lerp(-0.42 * crouch, 0.56, Math.min(1, launchClamped));
        target.rShZ = THREE.MathUtils.lerp(-0.32 * crouch, 0.22, Math.min(1, launchClamped));
        target.rElX = THREE.MathUtils.lerp(-1.42, -0.92, Math.min(1, launchClamped));
        target.rElY = -0.45; // 掌心朝内经典上勾拳！

        // 左臂顺势拉护胸侧
        target.lShX = THREE.MathUtils.lerp(-0.65, 0.42, Math.min(1, launchClamped));
        target.lShZ = 0.46;
        target.lElX = -1.65;

        // 双腿从深蹲瞬间蹬直爆发！
        target.lLegX = THREE.MathUtils.lerp(-0.88 * crouch, -0.16, Math.min(1, launchClamped));
        target.lKneeX = THREE.MathUtils.lerp(1.36 * crouch, 0.16, Math.min(1, launchClamped));
        target.rLegX = THREE.MathUtils.lerp(0.68 * crouch, 0.24, Math.min(1, launchClamped));
        target.rKneeX = THREE.MathUtils.lerp(1.22 * crouch, 0.14, Math.min(1, launchClamped));
        break;
      }

      case 'dash_attack': {
        // 飞膝冲撞 / 蹬地猛冲破空重拳！
        const prep = p < 0.22 ? p / 0.22 : 1;
        const thrust = p < 0.22 ? 0 : easeOutExpo(Math.min(1, (p - 0.22) / 0.46));

        target.pelvisY = THREE.MathUtils.lerp(1.56, 1.98, thrust);
        target.pelvisPitch = THREE.MathUtils.lerp(0.46 * prep, 0.54, thrust);
        target.torsoPitch = 0.24;
        target.torsoYaw = THREE.MathUtils.lerp(-0.56 * prep, 0.78, thrust);
        target.headPitch = -0.52;

        if (this.id === 'valkyrie') {
          // 珍珠白女武神：凌厉飞膝 + 超人突刺重拳！
          target.lLegX = THREE.MathUtils.lerp(-0.35, -1.48, thrust);
          target.lKneeX = THREE.MathUtils.lerp(0.65, 1.78, thrust);
          target.rLegX = THREE.MathUtils.lerp(0.42, 0.78, thrust);
          target.rKneeX = THREE.MathUtils.lerp(0.55, 0.26, thrust);
          target.rShX = THREE.MathUtils.lerp(0.45 * prep, -1.62, thrust);
          target.rElX = THREE.MathUtils.lerp(-1.45, -0.05, thrust);
          target.lShX = THREE.MathUtils.lerp(-0.85, 0.88, thrust);
          target.lShZ = 0.42;
          target.lElX = -0.75;
        } else {
          // 黑金暗影机：贴地猎豹贯拳直刺！
          target.pelvisY = THREE.MathUtils.lerp(1.52, 1.66, thrust);
          target.rShX = THREE.MathUtils.lerp(0.58 * prep, -1.66, thrust);
          target.rShY = THREE.MathUtils.lerp(-0.45, 0.26, thrust);
          target.rElX = THREE.MathUtils.lerp(-1.40, -0.04, thrust);
          target.lShX = THREE.MathUtils.lerp(-0.75, 0.96, thrust);
          target.lShZ = 0.52;
          target.lElX = -0.45;
          target.lLegX = THREE.MathUtils.lerp(-0.55, -0.82, thrust);
          target.lKneeX = THREE.MathUtils.lerp(0.88, 1.05, thrust);
          target.rLegX = THREE.MathUtils.lerp(0.52, 0.88, thrust);
          target.rKneeX = 0.24;
        }
        break;
      }

      case 'spin_kick': {
        // 360° 腾空回旋飞踢！全身离地高速旋转 360°，右腿如战斧笔直横扫踢出、左腿紧收！
        if (p < 0.15) {
          // 起跳蓄转
          const k = easeInOutQuad(p / 0.15);
          target.pelvisY = THREE.MathUtils.lerp(1.82, 1.54, k);
          target.pelvisYaw = -0.42 * k;
          target.pelvisPitch = 0.24 * k;
          target.lLegX = -0.58 * k;
          target.lKneeX = 0.95 * k;
          target.rLegX = 0.48 * k;
          target.rKneeX = 0.88 * k;
        } else if (p < 0.84) {
          // 凌空 360° 旋风横扫腿！
          const spinT = (p - 0.15) / 0.69;
          const kickPeak = Math.sin(spinT * Math.PI);
          // 完整 360° 顺畅旋转（-0.42 -> 2π）
          target.pelvisYaw = THREE.MathUtils.lerp(-0.42, Math.PI * 2, easeInOutQuad(spinT));
          target.pelvisY = 2.02 + kickPeak * 0.34;
          target.pelvisPitch = -0.24 * kickPeak;
          target.pelvisRoll = -0.42 * kickPeak; // 上身向左侧反倾配重，右腿高位如鞭水平横扫！
          target.torsoPitch = 0.14;
          target.torsoYaw = 0.38 * kickPeak;

          // 右腿笔直鞭踢横扫！
          target.rLegX = THREE.MathUtils.lerp(-0.35, -1.52, kickPeak);
          target.rLegZ = THREE.MathUtils.lerp(-0.14, -0.62, kickPeak);
          target.rKneeX = THREE.MathUtils.lerp(0.55, 0.04, kickPeak);
          target.rAnkleX = 0.55 * kickPeak; // 脚背绷直如刀锋！

          // 左腿凌空收膝折叠，超级帅气！
          target.lLegX = THREE.MathUtils.lerp(-0.35, -0.82, kickPeak);
          target.lKneeX = THREE.MathUtils.lerp(0.55, 1.72, kickPeak);

          // 双臂收紧贴胸加速旋转角动量
          target.rShX = -0.78;
          target.rShZ = 0.36;
          target.rElX = -1.85;
          target.lShX = -0.78;
          target.lShZ = -0.36;
          target.lElX = -1.85;
        } else {
          // 落地稳收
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
        // 高空纵跃 Meteor 下砸重拳！跃起双拳高举过顶蓄势 -> 下落暴扣砸裂停机坪！
        if (p < 0.46) {
          const rise = easeInOutQuad(p / 0.46);
          target.pelvisY = 1.92 + Math.sin(rise * Math.PI * 0.5) * 0.24;
          target.pelvisPitch = THREE.MathUtils.lerp(0.18, -0.28, rise);
          target.torsoPitch = THREE.MathUtils.lerp(0.10, -0.38, rise);
          target.torsoYaw = 0;

          // 双拳高举过头顶蓄势待发！
          target.rShX = THREE.MathUtils.lerp(-0.85, -2.86, rise);
          target.rShZ = THREE.MathUtils.lerp(0.15, 0.24, rise);
          target.rElX = THREE.MathUtils.lerp(-1.65, -0.38, rise);

          target.lShX = THREE.MathUtils.lerp(-0.92, -2.86, rise);
          target.lShZ = THREE.MathUtils.lerp(-0.15, -0.24, rise);
          target.lElX = THREE.MathUtils.lerp(-1.55, -0.38, rise);

          // 空中蓄力收腿
          target.lLegX = -0.78 * rise;
          target.lKneeX = 1.48 * rise;
          target.rLegX = -0.52 * rise;
          target.rKneeX = 1.25 * rise;
        } else if (p < 0.76) {
          // 陨石暴扣砸地！
          const slam = easeOutExpo((p - 0.46) / 0.30);
          target.pelvisY = THREE.MathUtils.lerp(2.12, 1.22, slam);
          target.pelvisPitch = THREE.MathUtils.lerp(-0.28, 0.54, slam);
          target.torsoPitch = THREE.MathUtils.lerp(-0.38, 0.52, slam);
          target.torsoYaw = THREE.MathUtils.lerp(0, 0.32, slam);
          target.headPitch = -0.35 * slam;

          // 右重拳为主、左拳为辅轰然砸向地面！
          target.rShX = THREE.MathUtils.lerp(-2.86, -0.46, slam);
          target.rShZ = THREE.MathUtils.lerp(0.24, 0.12, slam);
          target.rElX = THREE.MathUtils.lerp(-0.38, -0.10, slam);

          target.lShX = THREE.MathUtils.lerp(-2.86, -0.68, slam);
          target.lShZ = THREE.MathUtils.lerp(-0.24, -0.18, slam);
          target.lElX = THREE.MathUtils.lerp(-0.38, -0.36, slam);

          // 超级英雄三点式深蹲砸坑落地！
          target.lLegX = THREE.MathUtils.lerp(-0.78, -1.08, slam);
          target.lKneeX = THREE.MathUtils.lerp(1.48, 1.72, slam);
          target.rLegX = THREE.MathUtils.lerp(-0.52, 0.58, slam);
          target.rKneeX = THREE.MathUtils.lerp(1.25, 1.32, slam);
        } else {
          // 震坑起身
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
        // 黄金名场面：双拳硬碰硬死磕角力！弓步死蹬、右拳极限前顶、肌肉高频爆发震颤！
        const strain = Math.sin(t * 74.0 + phaseOff) * 0.032;
        const strain2 = Math.cos(t * 62.0 + phaseOff) * 0.024;
        const pushPulse = Math.sin(p * Math.PI * 3.0) * 0.05;

        target.pelvisY = 1.66 + strain * 0.4;
        target.pelvisPitch = 0.28 + pushPulse;
        target.torsoPitch = 0.22 + strain;
        target.torsoYaw = 0.78 + strain2; // 右肩极限前压顶死拳锋！
        target.torsoRoll = -0.10;
        target.headPitch = -0.28;

        // 右重拳笔直前顶到极限位置 + 高频角力发力震颤
        target.rShX = -1.58 + strain;
        target.rShY = 0.24 + strain2;
        target.rShZ = 0.06;
        target.rElX = -0.04 + Math.abs(strain) * 0.5;
        target.rElY = 0.65;

        // 左臂反拉绷紧肌肉维持角力重心
        target.lShX = 0.54 + strain2;
        target.lShZ = 0.52;
        target.lElX = -1.32;

        // 深沉弓步双脚死蹬地面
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
        // 硬派双臂交叉硬架格挡！绝无泡泡护盾，全靠铁臂贴面紧锁抗击！
        const hitRecoil = this.localShieldHit * 0.22;
        const hitVib = this.localShieldHit > 0.05 ? Math.sin(t * 85.0) * 0.05 * this.localShieldHit : 0;

        target.pelvisY = 1.64 - hitRecoil * 0.16;
        target.pelvisPitch = 0.18 - hitRecoil * 0.5;
        target.torsoPitch = 0.18 - hitRecoil * 0.75 + hitVib;
        target.torsoYaw = -0.16 + hitVib * 1.4;
        target.headPitch = 0.14; // 收下巴藏于交叉双臂之后！

        // 双小臂在面门与胸口前方死死交叉成 X 盾墙！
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

        // 沉马屈膝死死顶住冲击
        target.lLegX = -0.54;
        target.lLegZ = 0.20;
        target.lKneeX = 0.88;
        target.rLegX = 0.48;
        target.rLegZ = -0.20;
        target.rKneeX = 0.78;
        break;
      }

      case 'parry_counter': {
        // 电影级拳击：前 30% 侧身闪头滑步避开拳锋，后 70% 瞬间爆步拧腰轰出贴脸致命直拳！
        if (p < 0.30) {
          const slip = easeOutExpo(p / 0.30);
          target.pelvisY = THREE.MathUtils.lerp(1.66, 1.58, slip);
          target.pelvisPitch = THREE.MathUtils.lerp(0.18, 0.22, slip);
          target.torsoPitch = THREE.MathUtils.lerp(0.18, 0.26, slip);
          target.torsoRoll = THREE.MathUtils.lerp(0.14, 0.46, slip); // 上半身向右侧极速闪身避拳！
          target.torsoYaw = THREE.MathUtils.lerp(-0.28, -0.56, slip);
          target.headRoll = THREE.MathUtils.lerp(0.08, 0.28, slip);

          // 左臂从架挡起势拍格偏转（避免 p=0 掉臂跳变），右重拳蓄在颊侧准备反杀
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
          target.torsoYaw = THREE.MathUtils.lerp(-0.56, 0.98, counter); // 惊人爆发拧腰！

          // 致命贴脸迎击直拳轰穿面门！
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
        // 被重拳轰飞双脚犁地后滑！后仰 25°、双膝深屈双脚死踩地面刹车摩擦、双臂大张平衡！
        const skidVib = Math.sin(t * 58.0) * 0.025 * (1 - p * 0.5);
        const brace = Math.sin(Math.min(1, p / 0.85) * Math.PI * 0.5);

        target.pelvisY = 1.50 + skidVib;
        target.pelvisPitch = -0.44 * brace; // 明显后仰 -25°
        target.torsoPitch = -0.18 * brace + skidVib;
        target.torsoYaw = -0.16;
        target.headPitch = 0.36; // 死死盯住前方对手

        // 双臂张开稳住后滑平衡
        target.rShX = -0.62;
        target.rShZ = -0.88;
        target.rElX = -0.52;
        target.lShX = -0.70;
        target.lShZ = 0.88;
        target.lElX = -0.48;

        // 双腿前伸屈膝、脚跟死死犁地刹停！
        target.lLegX = -0.86;
        target.lLegZ = 0.24;
        target.lKneeX = 0.96;
        target.lAnkleX = -0.42; // 脚尖翘起、脚跟犁地摩擦！
        target.rLegX = -0.70;
        target.rLegZ = -0.24;
        target.rKneeX = 0.88;
        target.rAnkleX = -0.38;
        break;
      }

      case 'charge_start':
      case 'ult_startup': {
        // 超级蓄力拉拳！深沉马步下蹲、左臂前探瞄准、右重拳死拉腰后蓄满紫电/炽金并剧烈震颤！
        const charge = Math.max(state.chargeRatio, state.fistChargeGlow ?? 0, p);
        const vibAmp = 0.016 + charge * 0.036;
        const vib = Math.sin(t * 68.0) * vibAmp;
        const vib2 = Math.cos(t * 54.0) * vibAmp;

        target.pelvisY = 1.52;
        target.pelvisPitch = 0.22;
        target.torsoPitch = 0.16 + vib * 0.4;
        target.torsoYaw = -0.94 + vib * 0.8; // 极致拧腰蓄势拉弓！
        target.torsoRoll = 0.14;
        target.headPitch = -0.18;

        // 左臂笔直前探锁定敌机距离
        target.lShX = -1.48 + vib2 * 0.5;
        target.lShY = -0.28;
        target.lShZ = -0.06;
        target.lElX = -0.16;

        // 右重拳死死拉到腰后蓄满恐怖能量，剧烈震颤！
        target.rShX = 0.62 + vib;
        target.rShY = -0.46 + vib2;
        target.rShZ = -0.32;
        target.rElX = -1.52 + vib;
        target.rFistX = 0.15;

        // 稳如磐石深蹲弓马步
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

      case 'ult_active': {
        // 音速爆裂冲拳！全身前倾 35°+ 如炮弹贯穿，右重拳爆裂前冲到底！
        const blast = easeOutExpo(Math.min(1, p / 0.36));
        const trem = Math.sin(t * 78.0) * 0.02;

        target.pelvisY = 1.70;
        target.pelvisPitch = THREE.MathUtils.lerp(0.28, 0.64, blast); // 前倾 > 36° 如音速炮弹
        target.torsoPitch = THREE.MathUtils.lerp(0.18, 0.26, blast);
        target.torsoYaw = THREE.MathUtils.lerp(-0.94, 1.12, blast);
        target.headPitch = -0.62;

        // 右重拳全力贯穿轰出到极限！
        target.rShX = THREE.MathUtils.lerp(0.62, -1.66, blast) + trem;
        target.rShY = THREE.MathUtils.lerp(-0.46, 0.24, blast);
        target.rShZ = THREE.MathUtils.lerp(-0.32, 0.06, blast);
        target.rElX = THREE.MathUtils.lerp(-1.52, -0.02, blast);
        target.rElY = 0.82 * blast;

        // 左臂顺势爆甩至身后
        target.lShX = THREE.MathUtils.lerp(-1.48, 1.05, blast);
        target.lShZ = 0.48;
        target.lElX = -0.38;

        // 后脚蹬直爆射
        target.lLegX = THREE.MathUtils.lerp(-0.78, -0.84, blast);
        target.lKneeX = THREE.MathUtils.lerp(1.12, 0.92, blast);
        target.rLegX = THREE.MathUtils.lerp(0.68, 0.92, blast);
        target.rKneeX = THREE.MathUtils.lerp(0.78, 0.16, blast);
        target.rAnkleX = 0.42;
        break;
      }

      case 'ranged_light': {
        // 寸劲震气左掌/快拳冲击（纯拳脚流，无枪炮！）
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

      case 'ranged_heavy': {
        // 爆裂冲击波重拳直轰（右重拳轰出拳风激波，后坐微顿）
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
        // 受击仰头震退！下巴被重击震仰，上半身后甩失衡
        const flinch = Math.sin(p * Math.PI);
        target.pelvisY = 1.78 - flinch * 0.10;
        target.pelvisPitch = -0.28 * flinch;
        target.torsoPitch = -0.44 * flinch;
        target.torsoYaw = 0.42 * flinch;
        target.headPitch = -0.58 * flinch; // 仰头受击感拉满！

        target.rShX = -0.42 * flinch;
        target.rShZ = -0.78 * flinch;
        target.rElX = -0.75;
        target.lShX = -0.36 * flinch;
        target.lShZ = 0.78 * flinch;
        target.lElX = -0.75;
        break;
      }

      case 'armor_break': {
        // 防御崩解：屈膝踉跄低头震颤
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
        // 觉醒爆气咆哮：挺胸双拳下压爆发全身战意！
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

      case 'ko': {
        // 剧场版两拍崩塌倒地：先单膝重重砸跪停机坪 -> 再失能轰然倒地、轻度回弹阻尼、自然卸力沉落！
        if (p < 0.44) {
          const kneel = easeOutExpo(p / 0.44);
          target.pelvisY = THREE.MathUtils.lerp(1.88, 1.38, kneel);
          target.pelvisPitch = THREE.MathUtils.lerp(0.10, 0.38, kneel);
          target.pelvisRoll = 0.08 * kneel;
          target.torsoPitch = THREE.MathUtils.lerp(0.12, 0.58, kneel);
          target.torsoYaw = -0.20 * kneel;
          target.headPitch = 0.54 * kneel;

          target.rShX = 0.38 * kneel;
          target.rShZ = -0.48;
          target.rElX = -0.45;
          target.lShX = 0.44 * kneel;
          target.lShZ = 0.48;
          target.lElX = -0.42;

          target.lLegX = -1.24 * kneel;
          target.lKneeX = 1.66 * kneel;
          target.lAnkleX = -0.40 * kneel;
          target.rLegX = 0.22 * kneel;
          target.rKneeX = 1.54 * kneel;
          target.rAnkleX = 0.28 * kneel;
        } else {
          const u = (p - 0.44) / 0.56;
          // 躯干在 1.47s 前先砸触甲板并产生一次克制的阻尼回弹，双臂略滞后惯性拍落
          const bodyFall = easeInOutQuad(Math.min(1, u / 0.74));
          const impactU = Math.max(0, (u - 0.70) / 0.30);
          const bodyBounce =
            impactU > 0 ? Math.sin(impactU * Math.PI) * Math.exp(-impactU * 1.45) : 0;

          const armFall = easeInOutQuad(Math.min(1, u / 0.80));
          const armImpactU = Math.max(0, (u - 0.76) / 0.24);
          const armBounce =
            armImpactU > 0 ? Math.sin(armImpactU * Math.PI) * Math.exp(-armImpactU * 1.25) : 0;

          // 倒地后持续卸力微沉（覆盖 ko-45 -> ko-66 -> 切镜前，消除僵直死冻）
          const settle = 1 - Math.exp(-this.koPostImpactTime * 2.5);
          // 倒地过渡期右腿自然屈膝微抬随重心后倒，再于躺稳时双腿自然贴放甲板，消除过渡上弹与悬脚
          const legSwingT = Math.min(1, u / 0.42);
          const legSwing = 1 - (1 - legSwingT) * (1 - legSwingT);
          const midTuck = Math.sin(Math.min(1, u / 0.78) * Math.PI);

          target.pelvisY =
            THREE.MathUtils.lerp(1.26, 0.415, bodyFall) + bodyBounce * 0.045 - settle * 0.032;
          target.pelvisPitch =
            THREE.MathUtils.lerp(0.38, -1.36, bodyFall) + bodyBounce * 0.065 - settle * 0.03;
          target.pelvisRoll =
            THREE.MathUtils.lerp(0.08, 0.34, bodyFall) - bodyBounce * 0.035 + settle * 0.06;
          target.torsoPitch =
            THREE.MathUtils.lerp(0.58, -0.14, bodyFall) + bodyBounce * 0.065 - settle * 0.02;
          target.torsoYaw = THREE.MathUtils.lerp(-0.20, 0.24, bodyFall) + settle * 0.04;
          target.torsoRoll = 0.02 * bodyFall + settle * 0.02;

          // 头部停止死盯对手，随倒地侧翻重心自然微偏（转向镜头/低肩一侧，兼顾黑金暗影双角不穿地）
          target.headPitch =
            THREE.MathUtils.lerp(0.54, 0.10, bodyFall) - bodyBounce * 0.12 + settle * 0.04;
          target.headYaw = THREE.MathUtils.lerp(0.0, 0.22, armFall) + settle * 0.14;
          target.headRoll = THREE.MathUtils.lerp(0.0, -0.14, armFall) - settle * 0.08;

          // 右臂（侧翻高位侧）：外展斜甩过肩摊落甲板，先轻度回弹阻尼，再于 ko-45 -> ko-66 持续舒展沉地
          target.rShX = THREE.MathUtils.lerp(0.38, 1.26, armFall) - armBounce * 0.14 - settle * 0.10;
          target.rShY = THREE.MathUtils.lerp(0.30, -0.96, armFall) + armBounce * 0.08 - settle * 0.08;
          target.rShZ = THREE.MathUtils.lerp(-0.48, -1.36, armFall) - armBounce * 0.08 + settle * 0.09;
          target.rElX = THREE.MathUtils.lerp(-0.45, -1.04, armFall) - armBounce * 0.14 + settle * 0.30;
          target.rElY = THREE.MathUtils.lerp(0.35, -0.14, armFall) - settle * 0.14;
          target.rFistX = THREE.MathUtils.lerp(0.06, -0.04, armFall) + settle * 0.18;

          // 左臂（侧翻低位侧）：斜向髋侧自然摊落贴近甲板，侧面剪影完整舒展，ko-45 -> ko-66 明显卸力微沉
          target.lShX = THREE.MathUtils.lerp(0.44, 0.88, armFall) - armBounce * 0.14 + settle * 0.54;
          target.lShY = THREE.MathUtils.lerp(-0.24, -1.22, armFall) - armBounce * 0.06 - settle * 0.03;
          target.lShZ = THREE.MathUtils.lerp(0.48, 0.96, armFall) + armBounce * 0.08 + settle * 0.40;
          target.lElX = THREE.MathUtils.lerp(-0.42, -0.44, armFall) - armBounce * 0.14 + settle * 0.11;
          target.lElY = THREE.MathUtils.lerp(-0.32, 0.16, armFall) + settle * 0.16;
          target.lFistX = THREE.MathUtils.lerp(0.06, -0.04, armFall) + settle * 0.18;

          // 仰倒后双腿自然微屈且双踝放松跖屈，随 settle 重力微沉贴台，让真正承重的躯干/肩背与双靴共同贴合甲板
          target.lLegX = THREE.MathUtils.lerp(-1.24, -0.275, bodyFall) + settle * 0.042;
          target.lKneeX = THREE.MathUtils.lerp(1.66, 0.32, bodyFall) - settle * 0.03;
          target.lAnkleX = THREE.MathUtils.lerp(-0.40, 0.44, bodyFall) + settle * 0.06;
          target.rLegX = THREE.MathUtils.lerp(0.22, -0.355, legSwing) - midTuck * 0.62 + settle * 0.046;
          target.rKneeX = THREE.MathUtils.lerp(1.54, 0.40, bodyFall) - settle * 0.03;
          target.rAnkleX = THREE.MathUtils.lerp(0.28, 0.48, bodyFall) + settle * 0.06;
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
    const distance = THREE.MathUtils.clamp(axis.length(), Math.abs(upper - lower) + 0.001, upper + lower - 0.001);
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

    let contactGoal: THREE.Vector3;
    if (bothOnCam) {
      // Center along fighter axis between the two shoulders and project cleanly in front of BOTH
      // camera-side shoulders so the camera ray to the kissing gloves is 100% unobstructed.
      const defLat = (defShW.x - mid.x) * camSide.x + (defShW.z - mid.z) * camSide.z;
      const attLat = (attShW.x - mid.x) * camSide.x + (attShW.z - mid.z) * camSide.z;
      const shMidAlongAxis = (shMid.x - mid.x) * axis.x + (shMid.z - mid.z) * axis.z;
      const lateral = THREE.MathUtils.clamp(Math.max(0.46, Math.max(defLat, attLat) + 0.24), 0.44, 0.72);
      const goalY = THREE.MathUtils.clamp(shMid.y - 0.28, mid.y + 2.24, mid.y + 2.38);
      contactGoal = new THREE.Vector3(
        mid.x + axis.x * shMidAlongAxis + camSide.x * lateral,
        goalY,
        mid.z + axis.z * shMidAlongAxis + camSide.z * lateral,
      );
    } else {
      const lateral = THREE.MathUtils.clamp(0.42 - Math.max(0, shDist - 1.75) * 0.22, 0.16, 0.42);
      contactGoal = new THREE.Vector3(
        mid.x + camSide.x * lateral,
        mid.y + 2.38,
        mid.z + camSide.z * lateral,
      );
    }

    // Clamp contactGoal inside comfortable dual-arm reach so neither arm hyperextends
    const maxArmReach = 1.24;
    for (let iter = 0; iter < 2; iter++) {
      for (const shW of [defShW, attShW]) {
        const d = contactGoal.distanceTo(shW);
        if (d > maxArmReach) {
          contactGoal.lerp(shMid, THREE.MathUtils.clamp((d - maxArmReach) / d + 0.06, 0, 0.85));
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
    // The KO animation progress uses the unscaled presentation clock after hitstop.
    const poseDt = state.action === 'ko' && scaledDt > 0 ? unscaledDt : scaledDt;
    const dt = Math.min(Math.max(poseDt, 0), 0.1);
    const realDt = Math.min(Math.max(unscaledDt, 0), 0.1);
    this.elapsedTime += dt;
    const t = this.elapsedTime;

    // 离开 spin_kick 时将 pelvisYaw 归一化到 [-π, π]，防止回转抽搐
    if (this.lastAction === 'spin_kick' && state.action !== 'spin_kick') {
      const twoPi = Math.PI * 2;
      let wrapped = ((this.pose.pelvisYaw % twoPi) + twoPi) % twoPi;
      if (wrapped > Math.PI) wrapped -= twoPi;
      this.pose.pelvisYaw = wrapped;
    }
    if (state.action !== 'ko' || this.lastAction !== 'ko') {
      this.koPostImpactTime = 0;
    } else if (state.actionProgress >= 0.999) {
      this.koPostImpactTime += dt;
    }
    this.lastAction = state.action;

    // 1. 根节点世界坐标（精准叠加 state.airHeight 实现真实腾空飞踢、高跃下砸与空中交锋！）
    const airH = state.airHeight ?? 0;
    this.root.position.set(state.position.x, state.position.y + airH, state.position.z);
    this.root.rotation.set(0, state.yaw, 0);

    // 2. 爆发力阻尼驱动 15 关节武术骨骼
    const target = this.computeTargetPose(state, t);
    const isSnappyCombat =
      state.action === 'melee1' ||
      state.action === 'melee2' ||
      state.action === 'melee3' ||
      state.action === 'dash_attack' ||
      state.action === 'parry_counter' ||
      state.action === 'spin_kick' ||
      state.action === 'aerial_slam' ||
      state.action === 'fist_clash' ||
      state.action === 'ult_active';
    const snapLambda = isSnappyCombat ? 30.0 : 16.0;

    this.pose.pelvisY = damp(this.pose.pelvisY, target.pelvisY, snapLambda, dt);
    this.pose.pelvisPitch = damp(this.pose.pelvisPitch, target.pelvisPitch, snapLambda, dt);
    // spin_kick 期间高响应跟随 360° 旋踢角度
    this.pose.pelvisYaw =
      state.action === 'spin_kick'
        ? damp(this.pose.pelvisYaw, target.pelvisYaw, 42.0, dt)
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
        : state.action === 'spin_kick'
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

    // 2.8 真实靴底/整身承重点接地约束（不透明停机坪顶面 Y = 0.000m；仅留 0.1mm 浮点余量实零贴合，避免负值穿台与 Z-fighting）
    // - 地面承重动作：将真实最低靴底精准贴合台面实零（不穿地不浮空）；
    // - 腾空/跃击动作（含 airHeight > 0 过渡帧）：仅单向防穿台托底，绝不将空中摆动脚强行拉地；
    // - KO 动作：按整身 15 部件实际最低承重点贴合台面，保留已签收双臂卸力终态。
    const GROUND_TARGET_Y = 0.0001;
    this.root.updateMatrixWorld(true);
    const isAirborne = airH > 0.001 || state.position.y > 0.001;
    if (state.action === 'ko') {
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
        const isLeapingAction =
          isAirborne ||
          state.action === 'spin_kick' ||
          state.action === 'aerial_slam' ||
          state.action === 'melee3' ||
          state.action === 'dash_attack';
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

    if (state.action === 'fist_clash') this.poseClashArm(state);

    // 3. 极度克制微喷口尾焰：平时 0.0 完全隐藏，仅冲刺/高跃/音速冲拳瞬间短暂喷出极细气焰（硬帽 <= 1.38）
    const isAirBurst = airH > 0.35 || state.position.y > 0.55;
    const isBurstJet =
      state.isDashing ||
      state.action === 'dash' ||
      state.action === 'dash_attack' ||
      state.action === 'ult_active' ||
      (state.action === 'aerial_slam' && state.actionProgress < 0.72) ||
      (state.action === 'spin_kick' && state.actionProgress > 0.12 && state.actionProgress < 0.80) ||
      isAirBurst;

    const targetThrust = state.isKo ? 0.0 : isBurstJet ? Math.min(1.38, 1.08 + state.boostIntensity * 0.30) : 0.0;
    this.currentThrust = damp(this.currentThrust, targetThrust, isBurstJet ? 28 : 22, dt);
    if (this.currentThrust < 0.015) this.currentThrust = 0.0;

    this.thrusterMat.uniforms.uTime.value = t;
    this.thrusterMat.uniforms.uThrust.value = this.currentThrust;
    const showFlame = this.currentThrust > 0.02;
    for (let i = 0; i < this.thrusterFlames.length; i++) {
      this.thrusterFlames[i].visible = showFlame;
    }

    // 4. 材质状态同步（五大实体材质恒定零自发光！仅 fistGlowMat 随 fistChargeGlow 点亮双拳与小臂导管）
    this.localHitFlash = Math.max(state.hitFlash, this.localHitFlash - realDt * 12.0);
    const fistGlow =
      state.fistChargeGlow !== undefined
        ? state.fistChargeGlow
        : state.action === 'charge_start' || state.action === 'ult_startup'
          ? Math.max(0.35, state.chargeRatio)
          : state.action === 'ult_active' ||
              state.action === 'fist_clash' ||
              state.action === 'aerial_slam'
            ? 0.95
            : 0.0;

    this.materials.updateVisualState({
      hitFlash: this.localHitFlash,
      overdrive: state.isOverdrive || this.overdriveOverride,
      phaseTwo: state.isPhaseTwo,
      overclocked: state.isOverclocked,
      chargeRatio: state.chargeRatio,
      fistChargeGlow: fistGlow,
      phaseShiftAlpha: state.phaseShiftAlpha,
      isKo: state.isKo,
      time: t,
    });

    // 5. 彻底取消大泡泡护盾球！仅在受击格挡/弹反瞬间于交叉小臂前方 0.55m 闪出极小冲击偏转弧光
    this.localShieldHit = Math.max(state.shieldHitFlash, this.localShieldHit - dt * 6.5);
    this.localParryFlash = Math.max(state.parryFlash, this.localParryFlash - dt * 5.0);

    const guardFlashOpacity = state.isKo
      ? 0
      : Math.max(this.localShieldHit * 0.52, this.localParryFlash * 0.72);

    this.shieldMesh.visible = guardFlashOpacity > 0.04;
    if (this.shieldMesh.visible) {
      this.shieldMesh.position.set(0, this.pose.pelvisY + 0.56, 0.34);
      const su = this.shieldMat.uniforms;
      su.uTime.value = t;
      su.uOpacity.value = guardFlashOpacity;
      su.uShieldIntegrity.value = state.shieldRatio;
      su.uHitFlash.value = this.localShieldHit;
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
    this.koPostImpactTime = 0;
    this.shieldMesh.visible = false;

    const base = createCombatStancePose();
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

export function createMechaRig(id: MechaId, textures: ProceduralTexturePack): IMechaRig {
  return new MechaRig(id, textures);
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
