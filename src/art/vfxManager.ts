/**
 * 高性能零 GC 专精 VFX 对象池管理器 (IVfxManager — v4.0《IRON CLASH // 赛博楼顶机甲对拳》电影级拳脚特效)
 * - 橘金热熔金属火星雨 (MoltenSparkPool, 640 实例 InstancedMesh, 细锐拉长亮金白芯+炽橘红尾+重力弹跳微光, renderOrder = 18)
 * - 白色/冷青超音速空气音爆环 (MuzzleShockRingPool 18 实例 + SupersonicShockwavePool 14 实例, 凌厉干净绝不糊白屏)
 * - 冷雨雾水汽尘埃与重击浓烟池 (VolumetricSmokePool, 192 实例, renderOrder = 11, 距相机 < 2.8m 平滑淡出彻底消除近景棱角)
 * - 精简拳风撕裂弧带 (SlashRibbon, 半透明冷白/淡紫/淡金高速空气撕裂轨, 告别傻大光剑, renderOrder = 13)
 * - 单拳蓄能电浆脉冲环与狂躁电弧 (ChargeVisual 双交叉体积片 + 拳锋跳动紫电/炽金火星, 彻底关闭冗余全图红线, renderOrder = 15)
 * - PBR 实体受光金属碎甲残骸池 (MetalDebrisPool, 128 实例, -18m/s² 重力+水泥弹跳留存, renderOrder = 13)
 * - 六边形护盾碎片 / 紧致爆炸核 / 等离子弹丸 / 速度残影 / 冲击束 / 能量波 / 4 盏受控动态点光源池 (峰值 <= 3.2)
 * - 严格遵守：全部 pow 底数 max(..., 0.0001)，热循环零 GC 分配，reset()/dispose() 零泄漏。
 */

import * as THREE from 'three';
import { MECHA_REGISTRY } from '../config/mechas';
import type { IVfxManager, MatchSlot, MechaId, ReadonlyVec3, VfxPresetId } from '../types/game';
import type { UltChargeBackdropStyle } from '../types/registry';
import { createBeamMaterial, createChargeRingMaterial } from './shaders/beamShader';

// ============================================================================
// 1. 通用逐实例 Alpha + Color 克制发光材质（硬帽防止 Additive 洗白屏）
// ============================================================================

function createInstancedGlowMaterial(
  hdrScale: number,
  fresnelPower = 0.0,
  maxLinear = 1.6,
  whiteCoreMix = 0.08,
  rimBase = 0.22,
  side: THREE.Side = THREE.DoubleSide,
): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uHdrScale: { value: hdrScale },
      uFresnelPower: { value: fresnelPower },
      uMaxLinear: { value: maxLinear },
      uWhiteCoreMix: { value: whiteCoreMix },
      uRimBase: { value: rimBase },
    },
    vertexShader: /* glsl */ `
      attribute float aAlpha;
      attribute vec3 aColor;

      varying float vAlpha;
      varying vec3 vColor;
      varying vec3 vViewNormal;
      varying vec3 vViewDir;

      void main() {
        vAlpha = aAlpha;
        vColor = aColor;

        vec4 worldPos = instanceMatrix * vec4(position, 1.0);
        vec3 rawN = mat3(instanceMatrix) * normal;
        vec3 transformedNormal = length(rawN) > 1e-5 ? normalize(rawN) : vec3(0.0, 0.0, 1.0);
        vec3 vn = normalMatrix * transformedNormal;
        vViewNormal = length(vn) > 1e-5 ? normalize(vn) : vec3(0.0, 0.0, 1.0);

        vec4 mvPos = modelViewMatrix * worldPos;
        vec3 vd = -mvPos.xyz;
        vViewDir = length(vd) > 1e-5 ? normalize(vd) : vec3(0.0, 0.0, 1.0);
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;

      uniform float uHdrScale;
      uniform float uFresnelPower;
      uniform float uMaxLinear;
      uniform float uWhiteCoreMix;
      uniform float uRimBase;

      varying float vAlpha;
      varying vec3 vColor;
      varying vec3 vViewNormal;
      varying vec3 vViewDir;

      void main() {
        if (vAlpha <= 0.005) discard;
        float rim = 1.0;
        if (uFresnelPower > 0.01) {
          vec3 vn = length(vViewNormal) > 1e-5 ? normalize(vViewNormal) : vec3(0.0, 0.0, 1.0);
          vec3 vd = length(vViewDir) > 1e-5 ? normalize(vViewDir) : vec3(0.0, 0.0, 1.0);
          float ndotv = abs(dot(vn, vd));
          rim = uRimBase + pow(max(1.0 - clamp(ndotv, 0.0, 1.0), 0.0001), uFresnelPower) * 1.45;
        }
        vec3 baseCol = mix(vColor, vec3(1.0), uWhiteCoreMix * vAlpha);
        vec3 col = min(baseCol * uHdrScale * rim, vec3(uMaxLinear)) * vAlpha;
        gl_FragColor = vec4(col, clamp(vAlpha * rim, 0.0, 1.0));
      }
    `,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side,
  });
}

// ============================================================================
// 2. 橘金热熔金属火星雨专精粒子池 (640 实例: 亮金白芯 + 炽橘红尾 + 地面弹跳微光)
// ============================================================================

interface MoltenSparkSlot {
  active: boolean;
  age: number;
  maxAge: number;
  px: number;
  py: number;
  pz: number;
  vx: number;
  vy: number;
  vz: number;
  scaleStart: number;
  scaleEnd: number;
  gravity: number;
  drag: number;
  restitution: number;
  bounceFlash: number;
  tintMix: number; // 0 = 纯橘金热熔铁花, 1 = 蓄力电弧染色(紫电/炽金)
  r: number;
  g: number;
  b: number;
}

function createMoltenSparkMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    vertexShader: /* glsl */ `
      attribute float aAlpha;
      attribute vec3 aColor;
      attribute float aHeat;
      attribute float aTintMix;

      varying float vAlpha;
      varying vec3 vColor;
      varying float vHeat;
      varying float vTintMix;
      varying float vAxisPos;

      void main() {
        vAlpha = aAlpha;
        vColor = aColor;
        vHeat = aHeat;
        vTintMix = aTintMix;
        // 几何体 Y 范围为 [-0.245, +0.245]，归一化到 [-1, 1]：+1 为炽白头部，-1 为炽橘红尾迹
        vAxisPos = clamp(position.y / 0.245, -1.0, 1.0);

        vec4 worldPos = instanceMatrix * vec4(position, 1.0);
        gl_Position = projectionMatrix * modelViewMatrix * worldPos;
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;

      varying float vAlpha;
      varying vec3 vColor;
      varying float vHeat;
      varying float vTintMix;
      varying float vAxisPos;

      void main() {
        if (vAlpha <= 0.005) discard;

        // 头部(+1)为亮金白芯，中段为炽亮橘金，尾部(-1)拖出深炽橘红火星余烬
        float headT = clamp(vAxisPos * 0.5 + 0.5, 0.0, 1.0);
        float whiteTip = pow(max(smoothstep(0.42, 0.98, headT), 0.0001), 1.65);
        float midHot = smoothstep(0.08, 0.72, headT);

        vec3 emberTail = vec3(1.18, 0.16, 0.015);
        vec3 moltenOrange = vec3(1.92, 0.72, 0.10);
        vec3 brightGoldWhite = vec3(2.12, 1.94, 1.44);

        vec3 ironSpark = mix(emberTail, moltenOrange, midHot);
        ironSpark = mix(ironSpark, brightGoldWhite, whiteTip * (0.72 + 0.28 * vHeat));

        // 若为蓄力单拳紫电/电弧火星，则混合高电压电弧芯色
        vec3 arcSpark = mix(vColor * 1.45, mix(vColor, vec3(1.0, 0.96, 1.0), 0.72) * 2.0, whiteTip);
        vec3 finalSpark = mix(ironSpark, arcSpark, vTintMix);

        // 弹跳瞬间产生细锐灼热微闪（严格硬帽 <= 2.15，精准触发刀锋级 Bloom 而不糊白）
        float glint = 1.0 + vHeat * 0.42;
        vec3 col = min(finalSpark * glint, vec3(2.15)) * vAlpha;
        float tailAlpha = smoothstep(0.0, 0.22, headT);
        gl_FragColor = vec4(col, clamp(vAlpha * tailAlpha * 0.68, 0.0, 0.68));
      }
    `,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
  });
}

class MoltenSparkPool {
  public readonly mesh: THREE.InstancedMesh;
  private readonly slots: MoltenSparkSlot[] = [];
  private readonly alphaArray: Float32Array;
  private readonly colorArray: Float32Array;
  private readonly heatArray: Float32Array;
  private readonly tintMixArray: Float32Array;
  private readonly alphaAttr: THREE.InstancedBufferAttribute;
  private readonly colorAttr: THREE.InstancedBufferAttribute;
  private readonly heatAttr: THREE.InstancedBufferAttribute;
  private readonly tintMixAttr: THREE.InstancedBufferAttribute;
  private cursor = 0;

  private readonly tmpPos = new THREE.Vector3();
  private readonly tmpQuat = new THREE.Quaternion();
  private readonly tmpScale = new THREE.Vector3();
  private readonly tmpMat = new THREE.Matrix4();
  private readonly tmpDir = new THREE.Vector3();
  private readonly upAxis = new THREE.Vector3(0, 1, 0);

  constructor(capacity: number, renderOrder: number) {
    // 细锐针状拉长火星几何体（Y 半长 ~ 0.245，高速下按速度轴向拉长至炽亮细丝）
    const geo = new THREE.OctahedronGeometry(0.068, 0);
    geo.scale(0.18, 3.6, 0.18);

    this.alphaArray = new Float32Array(capacity);
    this.colorArray = new Float32Array(capacity * 3);
    this.heatArray = new Float32Array(capacity);
    this.tintMixArray = new Float32Array(capacity);
    this.alphaAttr = new THREE.InstancedBufferAttribute(this.alphaArray, 1);
    this.colorAttr = new THREE.InstancedBufferAttribute(this.colorArray, 3);
    this.heatAttr = new THREE.InstancedBufferAttribute(this.heatArray, 1);
    this.tintMixAttr = new THREE.InstancedBufferAttribute(this.tintMixArray, 1);

    geo.setAttribute('aAlpha', this.alphaAttr);
    geo.setAttribute('aColor', this.colorAttr);
    geo.setAttribute('aHeat', this.heatAttr);
    geo.setAttribute('aTintMix', this.tintMixAttr);

    const mat = createMoltenSparkMaterial();
    this.mesh = new THREE.InstancedMesh(geo, mat, capacity);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = renderOrder;

    this.tmpMat.makeScale(0, 0, 0);
    for (let i = 0; i < capacity; i++) {
      this.mesh.setMatrixAt(i, this.tmpMat);
      this.slots.push({
        active: false,
        age: 0,
        maxAge: 0.4,
        px: 0,
        py: 0,
        pz: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        scaleStart: 1,
        scaleEnd: 0.1,
        gravity: 18.5,
        drag: 1.8,
        restitution: 0.48,
        bounceFlash: 0,
        tintMix: 0,
        r: 1.0,
        g: 0.58,
        b: 0.14,
      });
    }
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  public emit(params: {
    px: number;
    py: number;
    pz: number;
    vx: number;
    vy: number;
    vz: number;
    maxAge: number;
    scaleStart: number;
    scaleEnd: number;
    gravity: number;
    drag: number;
    tintMix?: number;
    color?: THREE.Color;
  }): void {
    const slot = this.slots[this.cursor];
    this.cursor = (this.cursor + 1) % this.slots.length;

    slot.active = true;
    slot.age = 0;
    slot.maxAge = params.maxAge;
    slot.px = params.px;
    slot.py = params.py;
    slot.pz = params.pz;
    slot.vx = params.vx;
    slot.vy = params.vy;
    slot.vz = params.vz;
    slot.scaleStart = params.scaleStart;
    slot.scaleEnd = params.scaleEnd;
    slot.gravity = params.gravity;
    slot.drag = params.drag;
    slot.restitution = 0.40 + Math.random() * 0.18;
    slot.bounceFlash = 0.55; // 诞生瞬间炽热白金闪耀
    slot.tintMix = params.tintMix ?? 0.0;
    if (params.color) {
      slot.r = params.color.r;
      slot.g = params.color.g;
      slot.b = params.color.b;
    } else {
      slot.r = 1.0;
      slot.g = 0.56;
      slot.b = 0.12;
    }
  }

  public update(dt: number): void {
    let anyDirty = false;
    for (let i = 0; i < this.slots.length; i++) {
      const s = this.slots[i];
      if (!s.active) continue;
      anyDirty = true;

      s.age += dt;
      if (s.age >= s.maxAge) {
        s.active = false;
        this.alphaArray[i] = 0;
        this.heatArray[i] = 0;
        this.tmpMat.makeScale(0, 0, 0);
        this.mesh.setMatrixAt(i, this.tmpMat);
        continue;
      }

      const t = s.age / s.maxAge;
      const dampDrag = Math.exp(-s.drag * dt);
      s.vx *= dampDrag;
      s.vy = (s.vy - s.gravity * dt) * dampDrag;
      s.vz *= dampDrag;

      s.px += s.vx * dt;
      s.py += s.vy * dt;
      s.pz += s.vz * dt;

      // 湿润楼顶混凝土弹跳 + 火星微光迸溅（参考片 00:10 / 00:11 地面溅射感）
      if (s.py < 0.035 && s.vy < 0) {
        s.py = 0.035;
        s.vy = -s.vy * s.restitution;
        s.vx *= 0.78;
        s.vz *= 0.78;
        s.vx += (Math.random() - 0.5) * 1.4;
        s.vz += (Math.random() - 0.5) * 1.4;
        s.bounceFlash = 1.0;
      } else {
        s.bounceFlash = Math.max(0, s.bounceFlash - dt * 5.2);
      }

      const sc = THREE.MathUtils.lerp(s.scaleStart, s.scaleEnd, t);
      this.tmpPos.set(s.px, s.py, s.pz);

      this.tmpDir.set(s.vx, s.vy, s.vz);
      const speed = this.tmpDir.length();
      if (speed > 0.02) {
        this.tmpDir.multiplyScalar(1 / speed);
        this.tmpQuat.setFromUnitVectors(this.upAxis, this.tmpDir);
      } else {
        this.tmpQuat.identity();
      }
      // 细锐长丝拉伸：速度越快拖尾越长越利落，弹跳微光略微提宽便于捕捉
      const stretch = Math.min(2.6, 0.8 + speed * 0.11);
      const widthBoost = 1.0 + s.bounceFlash * 0.32;
      this.tmpScale.set(sc * widthBoost, sc * stretch, sc * widthBoost);

      this.tmpMat.compose(this.tmpPos, this.tmpQuat, this.tmpScale);
      this.mesh.setMatrixAt(i, this.tmpMat);

      this.alphaArray[i] = Math.min(1.0, Math.pow(Math.max(0, 1 - t), 1.18) + s.bounceFlash * 0.25);
      this.heatArray[i] = Math.max(0, (1 - t) * 0.65 + s.bounceFlash * 0.85);
      this.tintMixArray[i] = s.tintMix;

      const ci = i * 3;
      this.colorArray[ci] = s.r;
      this.colorArray[ci + 1] = s.g;
      this.colorArray[ci + 2] = s.b;
    }

    if (anyDirty) {
      this.mesh.instanceMatrix.needsUpdate = true;
      this.alphaAttr.needsUpdate = true;
      this.colorAttr.needsUpdate = true;
      this.heatAttr.needsUpdate = true;
      this.tintMixAttr.needsUpdate = true;
    }
  }

  public clear(): void {
    this.tmpMat.makeScale(0, 0, 0);
    for (let i = 0; i < this.slots.length; i++) {
      this.slots[i].active = false;
      this.alphaArray[i] = 0;
      this.heatArray[i] = 0;
      this.mesh.setMatrixAt(i, this.tmpMat);
    }
    this.mesh.instanceMatrix.needsUpdate = true;
    this.alphaAttr.needsUpdate = true;
    this.heatAttr.needsUpdate = true;
  }

  public dispose(): void {
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
  }
}

// ============================================================================
// 3. 精简凌厉拳风轨迹 Ribbon (半透明冷白 / 淡紫 / 淡金空气撕裂弧带，绝不画成傻大光剑！)
// ============================================================================

const SLASH_SEGMENTS = 18;

class SlashRibbon {
  public readonly mesh: THREE.Mesh;
  private readonly geometry: THREE.BufferGeometry;
  private readonly material: THREE.ShaderMaterial;
  private readonly positions: Float32Array;
  private readonly alphas: Float32Array;

  private readonly baseHistory: THREE.Vector3[] = [];
  private readonly tipHistory: THREE.Vector3[] = [];
  private readonly lifeHistory: Float32Array;
  private readonly tmpInner = new THREE.Vector3();
  private initialized = false;
  private hasActiveData = false;
  private time = 0;

  constructor(defaultColorHex: number) {
    const vertCount = SLASH_SEGMENTS * 2;
    this.positions = new Float32Array(vertCount * 3);
    this.alphas = new Float32Array(vertCount);
    const uvs = new Float32Array(vertCount * 2);
    const indices: number[] = [];

    for (let i = 0; i < SLASH_SEGMENTS; i++) {
      this.baseHistory.push(new THREE.Vector3());
      this.tipHistory.push(new THREE.Vector3());
      const u = i / (SLASH_SEGMENTS - 1);
      uvs[i * 2 * 2] = u;
      uvs[i * 2 * 2 + 1] = 0; // 内侧风尾
      uvs[(i * 2 + 1) * 2] = u;
      uvs[(i * 2 + 1) * 2 + 1] = 1; // 外缘拳锋/踢锋破空前沿
      if (i < SLASH_SEGMENTS - 1) {
        const a = i * 2;
        const b = a + 1;
        const c = a + 2;
        const d = a + 3;
        indices.push(a, b, c, b, d, c);
      }
    }
    this.lifeHistory = new Float32Array(SLASH_SEGMENTS);

    this.geometry = new THREE.BufferGeometry();
    this.geometry.setAttribute('position', new THREE.BufferAttribute(this.positions, 3));
    this.geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    this.geometry.setAttribute('aAlpha', new THREE.BufferAttribute(this.alphas, 1));
    this.geometry.setIndex(indices);

    this.material = new THREE.ShaderMaterial({
      uniforms: {
        uColor: { value: new THREE.Color(defaultColorHex) },
        uTime: { value: 0 },
      },
      vertexShader: /* glsl */ `
        attribute float aAlpha;
        varying vec2 vUv;
        varying float vAlpha;
        void main() {
          vUv = uv;
          vAlpha = aAlpha;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        precision highp float;

        uniform vec3 uColor;
        uniform float uTime;

        varying vec2 vUv;
        varying float vAlpha;

        float hash21(vec2 p) {
          return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
        }

        float vNoise(vec2 p) {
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
          if (vAlpha <= 0.005) discard;

          // 疾速向后淡出（短促干脆的拳风撕裂轨迹，绝不拖成冗长荧光棒）
          float tailFade = pow(max(1.0 - vUv.x, 0.0001), 1.85);
          float headSoft = smoothstep(0.0, 0.06, vUv.x);

          // 高速空气流线纹理（细密纵向风丝）
          float streakA = 0.5 + 0.5 * sin(vUv.y * 26.0 + vUv.x * 6.0 - uTime * 18.0);
          float streakB = vNoise(vec2(vUv.x * 16.0 - uTime * 22.0, vUv.y * 10.0));
          float windStriation = 0.42 + 0.36 * pow(max(streakA, 0.0001), 3.0) + 0.28 * streakB;

          // 宽度横截面：内缘轻薄透明 -> 外侧 22% 锐利空气破风白线 -> 最外端平滑收口
          float crossMask = smoothstep(0.04, 0.58, vUv.y) * smoothstep(1.0, 0.92, vUv.y);
          float leadingEdge = pow(max(smoothstep(0.68, 0.96, vUv.y), 0.0001), 2.4);

          // 配色：72% 凌厉冷白气浪 + 28% 极淡紫/淡金拳风残色（绝不霓虹艳俗）
          vec3 paleAccent = mix(vec3(0.90, 0.95, 1.0), uColor, 0.28);
          vec3 airWhite = vec3(1.48, 1.54, 1.62);
          vec3 col = mix(paleAccent * 1.12, airWhite, leadingEdge * 0.78);
          col = min(col * (0.85 + 0.32 * windStriation), vec3(1.68));

          // 轻薄通透空气撕裂感（最高透明上限 <= 0.54，绝不挡住重工机甲剪影）
          float alpha = clamp(
            vAlpha * tailFade * (0.35 + 0.65 * headSoft) * crossMask * windStriation * (0.36 + 0.52 * leadingEdge),
            0.0,
            0.54
          );
          if (alpha <= 0.006) discard;

          gl_FragColor = vec4(col, alpha);
        }
      `,
      transparent: true,
      depthWrite: false,
      blending: THREE.NormalBlending,
      side: THREE.DoubleSide,
    });

    this.mesh = new THREE.Mesh(this.geometry, this.material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 13;
    this.mesh.visible = false;
  }

  /**
   * 采样拳锋/踢锋与收窄后的内缘点，生成紧致凌厉的拳风残影弧带。
   */
  public sample(
    bladeBase: THREE.Vector3,
    bladeTip: THREE.Vector3,
    active: boolean,
    colorHex?: number,
    outTipDelta?: THREE.Vector3,
  ): number {
    if (colorHex !== undefined) {
      (this.material.uniforms.uColor.value as THREE.Color).setHex(colorHex);
    }

    if (active) {
      // 将带宽收窄至外半段，防止长挂点间距画成宽大光剑，只保留凌厉拳风/鞭腿风刃宽度
      this.tmpInner.lerpVectors(bladeTip, bladeBase, 0.46);

      if (!this.initialized) {
        for (let i = 0; i < SLASH_SEGMENTS; i++) {
          this.baseHistory[i].copy(this.tmpInner);
          this.tipHistory[i].copy(bladeTip);
          this.lifeHistory[i] = 0;
        }
        this.initialized = true;
        this.baseHistory[0].copy(this.tmpInner);
        this.tipHistory[0].copy(bladeTip);
        this.lifeHistory[0] = 1.0;
        this.hasActiveData = true;
        return 0;
      }

      const distSq = bladeTip.distanceToSquared(this.tipHistory[0]);
      if (distSq < 0.0036) {
        // 慢动作定格时保持拳风弧带定格形态
        this.lifeHistory[0] = 1.0;
        this.hasActiveData = true;
        return 0;
      }

      if (outTipDelta) {
        outTipDelta.subVectors(bladeTip, this.tipHistory[0]);
      }

      for (let i = SLASH_SEGMENTS - 1; i > 0; i--) {
        this.baseHistory[i].copy(this.baseHistory[i - 1]);
        this.tipHistory[i].copy(this.tipHistory[i - 1]);
        this.lifeHistory[i] = this.lifeHistory[i - 1] * 0.87;
      }
      this.baseHistory[0].copy(this.tmpInner);
      this.tipHistory[0].copy(bladeTip);
      this.lifeHistory[0] = 1.0;
      this.hasActiveData = true;
      return distSq;
    } else {
      this.initialized = false;
      return 0;
    }
  }

  public update(dt: number): void {
    this.time += dt;
    this.material.uniforms.uTime.value = this.time;
    if (!this.hasActiveData) return;

    let maxLife = 0;
    // 疾速干脆消散（仅在出拳/旋风踢挥出瞬间划出速度感空气撕裂）
    const decay = dt * 9.6;
    for (let i = 0; i < SLASH_SEGMENTS; i++) {
      this.lifeHistory[i] = Math.max(0, this.lifeHistory[i] - decay);
      if (this.lifeHistory[i] > maxLife) maxLife = this.lifeHistory[i];

      const bi = i * 6;
      const ti = bi + 3;
      const b = this.baseHistory[i];
      const tp = this.tipHistory[i];

      this.positions[bi] = b.x;
      this.positions[bi + 1] = b.y;
      this.positions[bi + 2] = b.z;
      this.positions[ti] = tp.x;
      this.positions[ti + 1] = tp.y;
      this.positions[ti + 2] = tp.z;

      this.alphas[i * 2] = this.lifeHistory[i];
      this.alphas[i * 2 + 1] = this.lifeHistory[i];
    }

    if (maxLife <= 0.005) {
      this.hasActiveData = false;
      this.mesh.visible = false;
      return;
    }

    this.mesh.visible = true;
    (this.geometry.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    (this.geometry.attributes.aAlpha as THREE.BufferAttribute).needsUpdate = true;
  }

  public clear(): void {
    this.initialized = false;
    this.hasActiveData = false;
    this.lifeHistory.fill(0);
    this.mesh.visible = false;
  }

  public dispose(): void {
    this.geometry.dispose();
    this.material.dispose();
  }
}

// ============================================================================
// 4. 冷雨雾水汽尘埃 & 暗黑冲击浓烟池 (192 实例, renderOrder = 11, 距相机 < 2.8m 平滑淡出)
// ============================================================================

interface SmokeSlot {
  active: boolean;
  age: number;
  maxAge: number;
  heatDuration: number;
  maxAlpha: number;
  px: number;
  py: number;
  pz: number;
  vx: number;
  vy: number;
  vz: number;
  rx: number;
  ry: number;
  rz: number;
  vrx: number;
  vry: number;
  vrz: number;
  scaleStart: number;
  scaleEnd: number;
  squashY: number;
  buoyancy: number;
  drag: number;
  r: number;
  g: number;
  b: number;
  seed: number;
}

class VolumetricSmokePool {
  public readonly mesh: THREE.InstancedMesh;
  private readonly slots: SmokeSlot[] = [];
  private readonly alphaArray: Float32Array;
  private readonly colorArray: Float32Array;
  private readonly heatArray: Float32Array;
  private readonly seedArray: Float32Array;
  private readonly alphaAttr: THREE.InstancedBufferAttribute;
  private readonly colorAttr: THREE.InstancedBufferAttribute;
  private readonly heatAttr: THREE.InstancedBufferAttribute;
  private readonly seedAttr: THREE.InstancedBufferAttribute;
  private cursor = 0;

  private readonly tmpPos = new THREE.Vector3();
  private readonly tmpQuat = new THREE.Quaternion();
  private readonly tmpScale = new THREE.Vector3();
  private readonly tmpMat = new THREE.Matrix4();
  private readonly tmpEuler = new THREE.Euler();

  constructor(capacity: number, renderOrder: number) {
    // 高细分平滑云团球体（彻底消除低模十二面体三角棱面，配合 3 层 fBM 软边缘消融）
    const geo = new THREE.SphereGeometry(0.58, 24, 18);

    this.alphaArray = new Float32Array(capacity);
    this.colorArray = new Float32Array(capacity * 3);
    this.heatArray = new Float32Array(capacity);
    this.seedArray = new Float32Array(capacity);
    this.alphaAttr = new THREE.InstancedBufferAttribute(this.alphaArray, 1);
    this.colorAttr = new THREE.InstancedBufferAttribute(this.colorArray, 3);
    this.heatAttr = new THREE.InstancedBufferAttribute(this.heatArray, 1);
    this.seedAttr = new THREE.InstancedBufferAttribute(this.seedArray, 1);

    geo.setAttribute('aAlpha', this.alphaAttr);
    geo.setAttribute('aColor', this.colorAttr);
    geo.setAttribute('aHeat', this.heatAttr);
    geo.setAttribute('aSeed', this.seedAttr);

    const mat = new THREE.ShaderMaterial({
      vertexShader: /* glsl */ `
        attribute float aAlpha;
        attribute vec3 aColor;
        attribute float aHeat;
        attribute float aSeed;

        varying float vAlpha;
        varying vec3 vColor;
        varying float vHeat;
        varying float vSeed;
        varying float vCamDist;
        varying vec3 vLocalPos;
        varying vec3 vViewNormal;
        varying vec3 vViewDir;
        varying vec3 vWorldNormal;

        void main() {
          vAlpha = aAlpha;
          vColor = aColor;
          vHeat = aHeat;
          vSeed = aSeed;
          vLocalPos = position;

          vec4 worldPos = instanceMatrix * vec4(position, 1.0);
          vec3 rawN = mat3(instanceMatrix) * normal;
          vec3 worldN = length(rawN) > 1e-5 ? normalize(rawN) : vec3(0.0, 0.0, 1.0);
          vWorldNormal = worldN;
          vec3 vn = normalMatrix * worldN;
          vViewNormal = length(vn) > 1e-5 ? normalize(vn) : vec3(0.0, 0.0, 1.0);

          vec4 mvPos = modelViewMatrix * worldPos;
          vCamDist = length(mvPos.xyz);
          vec3 vd = -mvPos.xyz;
          vViewDir = length(vd) > 1e-5 ? normalize(vd) : vec3(0.0, 0.0, 1.0);
          gl_Position = projectionMatrix * mvPos;
        }
      `,
      fragmentShader: /* glsl */ `
        precision highp float;

        varying float vAlpha;
        varying vec3 vColor;
        varying float vHeat;
        varying float vSeed;
        varying float vCamDist;
        varying vec3 vLocalPos;
        varying vec3 vViewNormal;
        varying vec3 vViewDir;
        varying vec3 vWorldNormal;

        float hash31(vec3 p) {
          p = fract(p * 0.3183099 + 0.1);
          p *= 17.0;
          return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
        }

        float noise3(vec3 x) {
          vec3 i = floor(x);
          vec3 f = fract(x);
          f = f * f * (3.0 - 2.0 * f);
          return mix(
            mix(
              mix(hash31(i + vec3(0.0, 0.0, 0.0)), hash31(i + vec3(1.0, 0.0, 0.0)), f.x),
              mix(hash31(i + vec3(0.0, 1.0, 0.0)), hash31(i + vec3(1.0, 1.0, 0.0)), f.x),
              f.y
            ),
            mix(
              mix(hash31(i + vec3(0.0, 0.0, 1.0)), hash31(i + vec3(1.0, 0.0, 1.0)), f.x),
              mix(hash31(i + vec3(0.0, 1.0, 1.0)), hash31(i + vec3(1.0, 1.0, 1.0)), f.x),
              f.y
            ),
            f.z
          );
        }

        void main() {
          if (vAlpha <= 0.005) discard;

          // 死命令：距相机 < 2.8m 平滑淡出，彻底消除特写镜头下近景烟团贴脸棱角！
          float camFade = smoothstep(1.15, 2.8, vCamDist);
          if (camFade <= 0.005) discard;

          vec3 Nv = length(vViewNormal) > 1e-5 ? normalize(vViewNormal) : vec3(0.0, 0.0, 1.0);
          vec3 Vv = length(vViewDir) > 1e-5 ? normalize(vViewDir) : vec3(0.0, 0.0, 1.0);
          float ndotv = clamp(dot(Nv, Vv), 0.0, 1.0);

          // 软边缘高阶 Fresnel 羽化至 0 + 3 层 fBM 有机云雾撕裂（彻底零三角棱面与球边）
          vec3 sampleP = vLocalPos * 2.8 + vec3(vSeed * 9.3, -vSeed * 5.7, vSeed * 4.1);
          float n = noise3(sampleP) * 0.55 + noise3(sampleP * 2.15 + 3.7) * 0.30 + noise3(sampleP * 4.4 - 2.1) * 0.15;
          float softEdge = pow(max(ndotv, 0.0001), 2.35);
          float billow = smoothstep(0.08, 0.85, softEdge * (0.45 + 0.95 * n));
          if (billow <= 0.006) discard;

          // 阴雨楼顶柔和顶光 + 城市漫反射微弱冷青轮廓
          vec3 Nw = length(vWorldNormal) > 1e-5 ? normalize(vWorldNormal) : vec3(0.0, 1.0, 0.0);
          float keyLit = clamp(dot(Nw, normalize(vec3(0.45, 0.84, 0.28))) * 0.5 + 0.5, 0.0, 1.0);
          float rimLift = pow(max(1.0 - ndotv, 0.0001), 2.8) * 0.10;
          vec3 smokeCol = vColor * (0.42 + 0.56 * keyLit) * (0.76 + 0.32 * n) + vec3(0.06, 0.09, 0.13) * rimLift;

          // 仅重击爆炸暗烟在 0.14s 内核心透出炽橘余火，雨雾水汽尘埃 (vHeat = 0) 保持冷白湿气感
          vec3 col = smokeCol;
          if (vHeat > 0.005) {
            float innerCore = pow(max(ndotv, 0.0001), 1.95) * (0.55 + 0.45 * n) * vHeat;
            vec3 ember = mix(vec3(1.18, 0.28, 0.04), vec3(1.48, 0.72, 0.18), pow(max(innerCore, 0.0001), 1.25));
            col = mix(smokeCol, ember, clamp(innerCore * 1.2, 0.0, 0.86));
          }

          float finalAlpha = clamp(billow * vAlpha * camFade, 0.0, 0.72);
          gl_FragColor = vec4(col, finalAlpha);
        }
      `,
      transparent: true,
      depthWrite: false,
      blending: THREE.NormalBlending,
      side: THREE.FrontSide,
    });

    this.mesh = new THREE.InstancedMesh(geo, mat, capacity);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = renderOrder;

    this.tmpMat.makeScale(0, 0, 0);
    for (let i = 0; i < capacity; i++) {
      this.mesh.setMatrixAt(i, this.tmpMat);
      this.slots.push({
        active: false,
        age: 0,
        maxAge: 1.0,
        heatDuration: 0.0,
        maxAlpha: 0.5,
        px: 0,
        py: 0,
        pz: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        rx: 0,
        ry: 0,
        rz: 0,
        vrx: 0,
        vry: 0,
        vrz: 0,
        scaleStart: 0.5,
        scaleEnd: 1.8,
        squashY: 0.85,
        buoyancy: 1.2,
        drag: 2.8,
        r: 0.62,
        g: 0.68,
        b: 0.76,
        seed: 0,
      });
    }
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  public emit(params: {
    px: number;
    py: number;
    pz: number;
    vx: number;
    vy: number;
    vz: number;
    maxAge: number;
    heatDuration: number;
    maxAlpha: number;
    scaleStart: number;
    scaleEnd: number;
    squashY?: number;
    buoyancy: number;
    drag: number;
    r: number;
    g: number;
    b: number;
    spinSpeed: number;
  }): void {
    const slot = this.slots[this.cursor];
    this.cursor = (this.cursor + 1) % this.slots.length;

    slot.active = true;
    slot.age = 0;
    slot.maxAge = params.maxAge;
    slot.heatDuration = params.heatDuration;
    slot.maxAlpha = params.maxAlpha;
    slot.px = params.px;
    slot.py = params.py;
    slot.pz = params.pz;
    slot.vx = params.vx;
    slot.vy = params.vy;
    slot.vz = params.vz;
    slot.rx = Math.random() * Math.PI * 2;
    slot.ry = Math.random() * Math.PI * 2;
    slot.rz = Math.random() * Math.PI * 2;
    slot.vrx = (Math.random() - 0.5) * params.spinSpeed;
    slot.vry = (Math.random() - 0.5) * params.spinSpeed;
    slot.vrz = (Math.random() - 0.5) * params.spinSpeed;
    slot.scaleStart = params.scaleStart;
    slot.scaleEnd = params.scaleEnd;
    slot.squashY = params.squashY ?? 0.86;
    slot.buoyancy = params.buoyancy;
    slot.drag = params.drag;
    slot.r = params.r;
    slot.g = params.g;
    slot.b = params.b;
    slot.seed = Math.random() * 10.0;
  }

  public update(dt: number): void {
    let anyDirty = false;
    for (let i = 0; i < this.slots.length; i++) {
      const s = this.slots[i];
      if (!s.active) continue;
      anyDirty = true;

      s.age += dt;
      if (s.age >= s.maxAge) {
        s.active = false;
        this.alphaArray[i] = 0;
        this.heatArray[i] = 0;
        this.tmpMat.makeScale(0, 0, 0);
        this.mesh.setMatrixAt(i, this.tmpMat);
        continue;
      }

      const t = s.age / s.maxAge;
      const damp = Math.exp(-s.drag * dt);
      s.vx *= damp;
      s.vy = (s.vy + s.buoyancy * dt) * damp;
      s.vz *= damp;

      s.px += s.vx * dt;
      s.py = Math.max(0.10, s.py + s.vy * dt);
      s.pz += s.vz * dt;

      s.rx += s.vrx * dt;
      s.ry += s.vry * dt;
      s.rz += s.vrz * dt;

      const expandT = 1.0 - Math.pow(Math.max(0, 1.0 - t), 1.9);
      const sc = THREE.MathUtils.lerp(s.scaleStart, s.scaleEnd, expandT);

      this.tmpPos.set(s.px, s.py, s.pz);
      this.tmpEuler.set(s.rx, s.ry, s.rz);
      this.tmpQuat.setFromEuler(this.tmpEuler);
      this.tmpScale.set(sc, sc * s.squashY, sc);
      this.tmpMat.compose(this.tmpPos, this.tmpQuat, this.tmpScale);
      this.mesh.setMatrixAt(i, this.tmpMat);

      const fadeIn = Math.min(1.0, s.age / 0.045);
      const fadeOut = Math.pow(Math.max(0, 1.0 - t), 1.45);
      this.alphaArray[i] = s.maxAlpha * fadeIn * fadeOut;

      this.heatArray[i] =
        s.heatDuration > 0.001
          ? Math.pow(Math.max(0, 1.0 - s.age / s.heatDuration), 1.6)
          : 0.0;
      this.seedArray[i] = s.seed;

      const ci = i * 3;
      this.colorArray[ci] = s.r;
      this.colorArray[ci + 1] = s.g;
      this.colorArray[ci + 2] = s.b;
    }

    if (anyDirty) {
      this.mesh.instanceMatrix.needsUpdate = true;
      this.alphaAttr.needsUpdate = true;
      this.colorAttr.needsUpdate = true;
      this.heatAttr.needsUpdate = true;
      this.seedAttr.needsUpdate = true;
    }
  }

  public clear(): void {
    this.tmpMat.makeScale(0, 0, 0);
    for (let i = 0; i < this.slots.length; i++) {
      this.slots[i].active = false;
      this.alphaArray[i] = 0;
      this.heatArray[i] = 0;
      this.mesh.setMatrixAt(i, this.tmpMat);
    }
    this.mesh.instanceMatrix.needsUpdate = true;
    this.alphaAttr.needsUpdate = true;
    this.heatAttr.needsUpdate = true;
  }

  public dispose(): void {
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
  }
}

// ============================================================================
// 5. PBR 实体金属碎甲残骸池 (128 实例, 真实重力/弹跳/摩擦/金属受光, renderOrder = 13)
// ============================================================================

interface DebrisSlot {
  active: boolean;
  resting: boolean;
  age: number;
  maxAge: number;
  px: number;
  py: number;
  pz: number;
  vx: number;
  vy: number;
  vz: number;
  rx: number;
  ry: number;
  rz: number;
  vrx: number;
  vry: number;
  vrz: number;
  sx: number;
  sy: number;
  sz: number;
  restitution: number;
}

class MetalDebrisPool {
  public readonly mesh: THREE.InstancedMesh;
  private readonly slots: DebrisSlot[] = [];
  private cursor = 0;

  private readonly tmpPos = new THREE.Vector3();
  private readonly tmpQuat = new THREE.Quaternion();
  private readonly tmpScale = new THREE.Vector3();
  private readonly tmpMat = new THREE.Matrix4();
  private readonly tmpEuler = new THREE.Euler();
  private readonly tmpColor = new THREE.Color();

  constructor(capacity: number, renderOrder: number) {
    const geo = this.createArmorShardGeometry();
    const mat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      metalness: 0.88,
      roughness: 0.34,
      emissive: 0x000000,
      emissiveIntensity: 0,
    });

    this.mesh = new THREE.InstancedMesh(geo, mat, capacity);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = renderOrder;

    this.tmpMat.makeScale(0, 0, 0);
    this.tmpColor.setHex(0x3a4250);
    for (let i = 0; i < capacity; i++) {
      this.mesh.setMatrixAt(i, this.tmpMat);
      this.mesh.setColorAt(i, this.tmpColor);
      this.slots.push({
        active: false,
        resting: false,
        age: 0,
        maxAge: 1.8,
        px: 0,
        py: 0,
        pz: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        rx: 0,
        ry: 0,
        rz: 0,
        vrx: 0,
        vry: 0,
        vrz: 0,
        sx: 1,
        sy: 1,
        sz: 1,
        restitution: 0.42,
      });
    }
    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.mesh.instanceColor) {
      this.mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
      this.mesh.instanceColor.needsUpdate = true;
    }
  }

  private createArmorShardGeometry(): THREE.BufferGeometry {
    const shape = new THREE.Shape();
    shape.moveTo(-0.15, -0.04);
    shape.lineTo(0.03, -0.09);
    shape.lineTo(0.17, -0.02);
    shape.lineTo(0.08, 0.085);
    shape.lineTo(-0.09, 0.065);
    shape.closePath();

    const extruded = new THREE.ExtrudeGeometry(shape, {
      depth: 0.032,
      bevelEnabled: true,
      bevelThickness: 0.008,
      bevelSize: 0.008,
      bevelSegments: 1,
    });
    extruded.center();

    const pos = extruded.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const y = pos.getY(i);
      const z = pos.getZ(i);
      pos.setZ(i, z + Math.abs(x) * 0.18 - y * 0.12);
    }
    const faceted = extruded.toNonIndexed();
    extruded.dispose();
    faceted.computeVertexNormals();
    return faceted;
  }

  public emit(params: {
    px: number;
    py: number;
    pz: number;
    vx: number;
    vy: number;
    vz: number;
    maxAge: number;
    sx: number;
    sy: number;
    sz: number;
    spinSpeed: number;
    color: THREE.Color;
  }): void {
    const idx = this.cursor;
    this.cursor = (this.cursor + 1) % this.slots.length;
    const slot = this.slots[idx];

    slot.active = true;
    slot.resting = false;
    slot.age = 0;
    slot.maxAge = params.maxAge;
    slot.px = params.px;
    slot.py = Math.max(0.12, params.py);
    slot.pz = params.pz;
    slot.vx = params.vx;
    slot.vy = params.vy;
    slot.vz = params.vz;
    slot.rx = Math.random() * Math.PI * 2;
    slot.ry = Math.random() * Math.PI * 2;
    slot.rz = Math.random() * Math.PI * 2;
    slot.vrx = (Math.random() - 0.5) * params.spinSpeed;
    slot.vry = (Math.random() - 0.5) * params.spinSpeed;
    slot.vrz = (Math.random() - 0.5) * params.spinSpeed;
    slot.sx = params.sx;
    slot.sy = params.sy;
    slot.sz = params.sz;
    slot.restitution = 0.36 + Math.random() * 0.18;

    this.mesh.setColorAt(idx, params.color);
    if (this.mesh.instanceColor) {
      this.mesh.instanceColor.needsUpdate = true;
    }
  }

  public update(dt: number): void {
    let anyDirty = false;
    const floorY = 0.08;

    for (let i = 0; i < this.slots.length; i++) {
      const s = this.slots[i];
      if (!s.active) continue;
      anyDirty = true;

      s.age += dt;
      if (s.age >= s.maxAge) {
        s.active = false;
        this.tmpMat.makeScale(0, 0, 0);
        this.mesh.setMatrixAt(i, this.tmpMat);
        continue;
      }

      if (!s.resting) {
        const airDamp = Math.exp(-0.26 * dt);
        s.vx *= airDamp;
        s.vz *= airDamp;
        s.vy -= 18.0 * dt;

        s.px += s.vx * dt;
        s.py += s.vy * dt;
        s.pz += s.vz * dt;

        if (s.py <= floorY && s.vy < 0) {
          s.py = floorY;
          if (Math.abs(s.vy) > 1.35) {
            s.vy = -s.vy * s.restitution;
            s.vx *= 0.68;
            s.vz *= 0.68;
            s.vrx *= 0.72;
            s.vry *= 0.72;
            s.vrz *= 0.72;
          } else {
            s.vy = 0;
            s.resting = true;
            s.rx = Math.round(s.rx / Math.PI) * Math.PI + (Math.random() - 0.5) * 0.25;
            s.vrx = 0;
            s.vrz = 0;
          }
        }
      } else {
        const slideDamp = Math.exp(-7.5 * dt);
        s.vx *= slideDamp;
        s.vz *= slideDamp;
        s.px += s.vx * dt;
        s.pz += s.vz * dt;
        s.vry *= Math.exp(-6.0 * dt);
      }

      s.rx += s.vrx * dt;
      s.ry += s.vry * dt;
      s.rz += s.vrz * dt;

      const t = s.age / s.maxAge;
      const shrink = t > 0.76 ? Math.pow(Math.max(0, 1.0 - (t - 0.76) / 0.24), 1.5) : 1.0;

      this.tmpPos.set(s.px, s.py, s.pz);
      this.tmpEuler.set(s.rx, s.ry, s.rz);
      this.tmpQuat.setFromEuler(this.tmpEuler);
      this.tmpScale.set(s.sx * shrink, s.sy * shrink, s.sz * shrink);
      this.tmpMat.compose(this.tmpPos, this.tmpQuat, this.tmpScale);
      this.mesh.setMatrixAt(i, this.tmpMat);
    }

    if (anyDirty) {
      this.mesh.instanceMatrix.needsUpdate = true;
    }
  }

  public clear(): void {
    this.tmpMat.makeScale(0, 0, 0);
    for (let i = 0; i < this.slots.length; i++) {
      this.slots[i].active = false;
      this.slots[i].resting = false;
      this.mesh.setMatrixAt(i, this.tmpMat);
    }
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  public dispose(): void {
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
  }
}

// ============================================================================
// 6. 白色 / 冷青超音速空气音爆环池 (18 实例, 干净凌厉压缩气浪，绝不糊白屏, renderOrder = 15)
// ============================================================================

interface MuzzleRingSlot {
  active: boolean;
  age: number;
  duration: number;
  scaleStart: number;
  scaleEnd: number;
  forwardSpeed: number;
  pos: THREE.Vector3;
  dir: THREE.Vector3;
  quat: THREE.Quaternion;
  r: number;
  g: number;
  b: number;
}

class MuzzleShockRingPool {
  public readonly mesh: THREE.InstancedMesh;
  private readonly slots: MuzzleRingSlot[] = [];
  private readonly alphaArray: Float32Array;
  private readonly colorArray: Float32Array;
  private readonly progArray: Float32Array;
  private readonly alphaAttr: THREE.InstancedBufferAttribute;
  private readonly colorAttr: THREE.InstancedBufferAttribute;
  private readonly progAttr: THREE.InstancedBufferAttribute;
  private cursor = 0;

  private readonly tmpScale = new THREE.Vector3();
  private readonly tmpMat = new THREE.Matrix4();
  private readonly zAxis = new THREE.Vector3(0, 0, 1);

  constructor(capacity: number, renderOrder: number) {
    const geo = new THREE.PlaneGeometry(2.0, 2.0);
    this.alphaArray = new Float32Array(capacity);
    this.colorArray = new Float32Array(capacity * 3);
    this.progArray = new Float32Array(capacity);
    this.alphaAttr = new THREE.InstancedBufferAttribute(this.alphaArray, 1);
    this.colorAttr = new THREE.InstancedBufferAttribute(this.colorArray, 3);
    this.progAttr = new THREE.InstancedBufferAttribute(this.progArray, 1);
    geo.setAttribute('aAlpha', this.alphaAttr);
    geo.setAttribute('aColor', this.colorAttr);
    geo.setAttribute('aProgress', this.progAttr);

    const mat = new THREE.ShaderMaterial({
      vertexShader: /* glsl */ `
        attribute float aAlpha;
        attribute vec3 aColor;
        attribute float aProgress;

        varying vec2 vUv;
        varying float vAlpha;
        varying vec3 vColor;
        varying float vProgress;
        varying float vCamDist;

        void main() {
          vUv = uv;
          vAlpha = aAlpha;
          vColor = aColor;
          vProgress = aProgress;
          vec4 worldPos = instanceMatrix * vec4(position, 1.0);
          vec4 mvPos = modelViewMatrix * worldPos;
          vCamDist = length(mvPos.xyz);
          gl_Position = projectionMatrix * mvPos;
        }
      `,
      fragmentShader: /* glsl */ `
        precision highp float;

        varying vec2 vUv;
        varying float vAlpha;
        varying vec3 vColor;
        varying float vProgress;
        varying float vCamDist;

        void main() {
          if (vAlpha <= 0.005) discard;
          float camFade = smoothstep(1.6, 3.4, vCamDist);
          if (camFade <= 0.005) discard;

          vec2 p = vUv * 2.0 - 1.0;
          float r = length(p);
          if (r > 1.0) discard;

          float ang = r > 1e-4 ? atan(p.y, p.x) : 0.0;

          // 锐利超音速压缩空气波前（前缘细锐凌厉 + 内侧薄雾尾波）
          float ringPos = mix(0.28, 0.90, vProgress);
          float sharpness = mix(14.0, 28.0, vProgress);
          float d1 = (r - ringPos) * sharpness;
          float primaryRing = exp(-(d1 * d1));

          // 内侧稀薄次级气浪波纹
          float d2 = (r - ringPos * 0.74) * (sharpness * 0.85);
          float innerRing = exp(-(d2 * d2)) * 0.34;

          // 极细马赫音爆放射气丝（模拟高速出拳/踢击/对拳震碎雨雾）
          float streaks = 0.76 + 0.24 * sin(ang * 18.0 + vProgress * 10.0) * cos(ang * 7.0 - vProgress * 6.0);
          float mask = (primaryRing * streaks + innerRing) * smoothstep(1.0, 0.86, r);
          if (mask <= 0.008) discard;

          // 84% 半透明冷白压缩空气 + 16% 极克制微弱环境色偏，彻底告别彩色激光泡！
          vec3 coldAir = vec3(0.90, 0.96, 1.0);
          vec3 airTint = mix(coldAir, vColor, 0.16);
          vec3 col = min(airTint * (1.22 + primaryRing * 0.34), vec3(1.58));

          float finalAlpha = clamp(mask * vAlpha * camFade * 0.64, 0.0, 0.60);
          gl_FragColor = vec4(col * finalAlpha, finalAlpha);
        }
      `,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
    });

    this.mesh = new THREE.InstancedMesh(geo, mat, capacity);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = renderOrder;

    this.tmpMat.makeScale(0, 0, 0);
    for (let i = 0; i < capacity; i++) {
      this.mesh.setMatrixAt(i, this.tmpMat);
      this.slots.push({
        active: false,
        age: 0,
        duration: 0.18,
        scaleStart: 0.4,
        scaleEnd: 2.4,
        forwardSpeed: 3.2,
        pos: new THREE.Vector3(),
        dir: new THREE.Vector3(0, 0, 1),
        quat: new THREE.Quaternion(),
        r: 0.88,
        g: 0.96,
        b: 1.0,
      });
    }
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  public spawn(
    pos: ReadonlyVec3,
    direction: ReadonlyVec3,
    color: THREE.Color,
    scale = 1.0,
  ): void {
    const s = this.slots[this.cursor];
    this.cursor = (this.cursor + 1) % this.slots.length;

    s.active = true;
    s.age = 0;
    s.duration = 0.15 + Math.min(0.11, scale * 0.032);
    s.scaleStart = 0.32 * scale;
    s.scaleEnd = 2.55 * scale;
    s.forwardSpeed = 3.4 * Math.max(0.65, Math.sqrt(scale));
    s.pos.set(pos.x, pos.y, pos.z);
    s.dir.set(direction.x, direction.y, direction.z);
    if (s.dir.lengthSq() < 1e-5) {
      s.dir.set(0, 0, 1);
    } else {
      s.dir.normalize();
    }
    s.quat.setFromUnitVectors(this.zAxis, s.dir);
    s.r = color.r;
    s.g = color.g;
    s.b = color.b;
  }

  public update(dt: number): void {
    let anyDirty = false;
    for (let i = 0; i < this.slots.length; i++) {
      const s = this.slots[i];
      if (!s.active) continue;
      anyDirty = true;

      s.age += dt;
      if (s.age >= s.duration) {
        s.active = false;
        this.alphaArray[i] = 0;
        this.tmpMat.makeScale(0, 0, 0);
        this.mesh.setMatrixAt(i, this.tmpMat);
        continue;
      }

      const t = s.age / s.duration;
      const eased = 1.0 - Math.pow(Math.max(0, 1.0 - t), 2.8);
      s.pos.addScaledVector(s.dir, s.forwardSpeed * (1.0 - t * 0.7) * dt);

      const sc = THREE.MathUtils.lerp(s.scaleStart, s.scaleEnd, eased);
      this.tmpScale.set(sc, sc, sc);
      this.tmpMat.compose(s.pos, s.quat, this.tmpScale);
      this.mesh.setMatrixAt(i, this.tmpMat);

      this.alphaArray[i] = Math.pow(Math.max(0, 1.0 - t), 1.55);
      this.progArray[i] = eased;
      const ci = i * 3;
      this.colorArray[ci] = s.r;
      this.colorArray[ci + 1] = s.g;
      this.colorArray[ci + 2] = s.b;
    }

    if (anyDirty) {
      this.mesh.instanceMatrix.needsUpdate = true;
      this.alphaAttr.needsUpdate = true;
      this.colorAttr.needsUpdate = true;
      this.progAttr.needsUpdate = true;
    }
  }

  public clear(): void {
    this.tmpMat.makeScale(0, 0, 0);
    for (let i = 0; i < this.slots.length; i++) {
      this.slots[i].active = false;
      this.alphaArray[i] = 0;
      this.mesh.setMatrixAt(i, this.tmpMat);
    }
    this.mesh.instanceMatrix.needsUpdate = true;
    this.alphaAttr.needsUpdate = true;
  }

  public dispose(): void {
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
  }
}

// ============================================================================
// 7. 地面与空间超音速气浪冲击波圆环 Shader (替换生硬霓虹圆环，呈现干净冷白压缩空气波)
// ============================================================================

function createSupersonicShockwaveMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    vertexShader: /* glsl */ `
      attribute float aAlpha;
      attribute vec3 aColor;
      attribute float aProgress;

      varying vec2 vUv;
      varying float vAlpha;
      varying vec3 vColor;
      varying float vProgress;
      varying float vCamDist;

      void main() {
        vUv = uv;
        vAlpha = aAlpha;
        vColor = aColor;
        vProgress = aProgress;
        vec4 worldPos = instanceMatrix * vec4(position, 1.0);
        vec4 mvPos = modelViewMatrix * worldPos;
        vCamDist = length(mvPos.xyz);
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;

      varying vec2 vUv;
      varying float vAlpha;
      varying vec3 vColor;
      varying float vProgress;
      varying float vCamDist;

      void main() {
        if (vAlpha <= 0.005) discard;
        float camFade = smoothstep(1.6, 3.4, vCamDist);
        if (camFade <= 0.005) discard;

        vec2 p = vUv * 2.0 - 1.0;
        float r = length(p);
        if (r > 1.0) discard;

        float ang = r > 1e-4 ? atan(p.y, p.x) : 0.0;

        // 主压缩气浪锋面（越扩散越纤细锐利）
        float ringCenter = 0.86;
        float sharpness = mix(11.0, 24.0, vProgress);
        float dMain = (r - ringCenter) * sharpness;
        float mainRing = exp(-(dMain * dMain));

        // 紧随其后的雨雾次级扰动波纹
        float dSub = (r - 0.68) * (sharpness * 0.72);
        float subRing = exp(-(dSub * dSub)) * 0.28;

        // 细微径向气流纹路
        float wisps = 0.78 + 0.22 * sin(ang * 20.0 + vProgress * 7.0);
        float mask = (mainRing * wisps + subRing) * smoothstep(1.0, 0.90, r);
        if (mask <= 0.006) discard;

        // 冷白超音速气浪为主(76%) + 淡微主题色(24%)，线性严格硬帽 <= 1.54 绝不糊白
        vec3 coldVapor = vec3(0.88, 0.95, 1.0);
        vec3 tint = mix(coldVapor, vColor, 0.24);
        vec3 col = min(tint * (1.20 + mainRing * 0.30), vec3(1.54));

        float finalAlpha = clamp(mask * vAlpha * camFade * 0.66, 0.0, 0.62);
        gl_FragColor = vec4(col * finalAlpha, finalAlpha);
      }
    `,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
  });
}

// ============================================================================
// 8. 专精发光 InstancedMesh 粒子池数据槽（护盾六边形碎片 / 爆炸火球核）
// ============================================================================

interface ParticleSlot {
  active: boolean;
  age: number;
  maxAge: number;
  px: number;
  py: number;
  pz: number;
  vx: number;
  vy: number;
  vz: number;
  rx: number;
  ry: number;
  rz: number;
  vrx: number;
  vry: number;
  vrz: number;
  scaleStart: number;
  scaleEnd: number;
  gravity: number;
  drag: number;
  r: number;
  g: number;
  b: number;
}

class InstancedParticlePool {
  public readonly mesh: THREE.InstancedMesh;
  private readonly slots: ParticleSlot[] = [];
  private readonly alphaArray: Float32Array;
  private readonly colorArray: Float32Array;
  private readonly alphaAttr: THREE.InstancedBufferAttribute;
  private readonly colorAttr: THREE.InstancedBufferAttribute;
  private readonly alignToVelocity: boolean;
  private cursor = 0;

  private readonly tmpPos = new THREE.Vector3();
  private readonly tmpQuat = new THREE.Quaternion();
  private readonly tmpScale = new THREE.Vector3();
  private readonly tmpMat = new THREE.Matrix4();
  private readonly tmpDir = new THREE.Vector3();
  private readonly tmpEuler = new THREE.Euler();
  private readonly upAxis = new THREE.Vector3(0, 1, 0);

  constructor(
    geometry: THREE.BufferGeometry,
    material: THREE.Material,
    capacity: number,
    renderOrder: number,
    alignToVelocity: boolean,
  ) {
    this.alignToVelocity = alignToVelocity;
    this.alphaArray = new Float32Array(capacity);
    this.colorArray = new Float32Array(capacity * 3);
    this.alphaAttr = new THREE.InstancedBufferAttribute(this.alphaArray, 1);
    this.colorAttr = new THREE.InstancedBufferAttribute(this.colorArray, 3);
    geometry.setAttribute('aAlpha', this.alphaAttr);
    geometry.setAttribute('aColor', this.colorAttr);

    this.mesh = new THREE.InstancedMesh(geometry, material, capacity);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = renderOrder;

    this.tmpMat.makeScale(0, 0, 0);
    for (let i = 0; i < capacity; i++) {
      this.mesh.setMatrixAt(i, this.tmpMat);
      this.slots.push({
        active: false,
        age: 0,
        maxAge: 1,
        px: 0,
        py: 0,
        pz: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        rx: 0,
        ry: 0,
        rz: 0,
        vrx: 0,
        vry: 0,
        vrz: 0,
        scaleStart: 1,
        scaleEnd: 0,
        gravity: 0,
        drag: 1,
        r: 1,
        g: 1,
        b: 1,
      });
    }
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  public emit(params: {
    px: number;
    py: number;
    pz: number;
    vx: number;
    vy: number;
    vz: number;
    maxAge: number;
    scaleStart: number;
    scaleEnd: number;
    gravity: number;
    drag: number;
    color: THREE.Color;
    spinSpeed?: number;
  }): void {
    const slot = this.slots[this.cursor];
    this.cursor = (this.cursor + 1) % this.slots.length;

    slot.active = true;
    slot.age = 0;
    slot.maxAge = params.maxAge;
    slot.px = params.px;
    slot.py = params.py;
    slot.pz = params.pz;
    slot.vx = params.vx;
    slot.vy = params.vy;
    slot.vz = params.vz;
    slot.rx = Math.random() * Math.PI * 2;
    slot.ry = Math.random() * Math.PI * 2;
    slot.rz = Math.random() * Math.PI * 2;
    const sp = params.spinSpeed ?? 0;
    slot.vrx = (Math.random() - 0.5) * sp;
    slot.vry = (Math.random() - 0.5) * sp;
    slot.vrz = (Math.random() - 0.5) * sp;
    slot.scaleStart = params.scaleStart;
    slot.scaleEnd = params.scaleEnd;
    slot.gravity = params.gravity;
    slot.drag = params.drag;
    slot.r = params.color.r;
    slot.g = params.color.g;
    slot.b = params.color.b;
  }

  public update(dt: number): void {
    let anyDirty = false;
    for (let i = 0; i < this.slots.length; i++) {
      const s = this.slots[i];
      if (!s.active) continue;
      anyDirty = true;

      s.age += dt;
      if (s.age >= s.maxAge) {
        s.active = false;
        this.alphaArray[i] = 0;
        this.tmpMat.makeScale(0, 0, 0);
        this.mesh.setMatrixAt(i, this.tmpMat);
        continue;
      }

      const t = s.age / s.maxAge;
      const dampDrag = Math.exp(-s.drag * dt);
      s.vx *= dampDrag;
      s.vy = (s.vy - s.gravity * dt) * dampDrag;
      s.vz *= dampDrag;

      s.px += s.vx * dt;
      s.py += s.vy * dt;
      s.pz += s.vz * dt;

      if (s.py < 0.04 && s.vy < 0) {
        s.py = 0.04;
        s.vy = -s.vy * 0.42;
        s.vx *= 0.72;
        s.vz *= 0.72;
      }

      const sc = THREE.MathUtils.lerp(s.scaleStart, s.scaleEnd, t);
      this.tmpPos.set(s.px, s.py, s.pz);

      if (this.alignToVelocity) {
        this.tmpDir.set(s.vx, s.vy, s.vz);
        const speed = this.tmpDir.length();
        if (speed > 0.01) {
          this.tmpDir.multiplyScalar(1 / speed);
          this.tmpQuat.setFromUnitVectors(this.upAxis, this.tmpDir);
        } else {
          this.tmpQuat.identity();
        }
        const stretch = Math.min(4.4, 0.85 + speed * 0.16);
        this.tmpScale.set(sc, sc * stretch, sc);
      } else {
        s.rx += s.vrx * dt;
        s.ry += s.vry * dt;
        s.rz += s.vrz * dt;
        this.tmpEuler.set(s.rx, s.ry, s.rz);
        this.tmpQuat.setFromEuler(this.tmpEuler);
        this.tmpScale.set(sc, sc, sc);
      }

      this.tmpMat.compose(this.tmpPos, this.tmpQuat, this.tmpScale);
      this.mesh.setMatrixAt(i, this.tmpMat);

      this.alphaArray[i] = Math.pow(Math.max(0, 1 - t), 1.35);
      const ci = i * 3;
      this.colorArray[ci] = s.r;
      this.colorArray[ci + 1] = s.g;
      this.colorArray[ci + 2] = s.b;
    }

    if (anyDirty) {
      this.mesh.instanceMatrix.needsUpdate = true;
      this.alphaAttr.needsUpdate = true;
      this.colorAttr.needsUpdate = true;
    }
  }

  public clear(): void {
    this.tmpMat.makeScale(0, 0, 0);
    for (let i = 0; i < this.slots.length; i++) {
      this.slots[i].active = false;
      this.alphaArray[i] = 0;
      this.mesh.setMatrixAt(i, this.tmpMat);
    }
    this.mesh.instanceMatrix.needsUpdate = true;
    this.alphaAttr.needsUpdate = true;
  }

  public dispose(): void {
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
  }
}

// ============================================================================
// 8B. 雷电将军级空间撕裂斜斩裂隙池 (SpatialRiftSlashPool, 4 组, NormalBlending 黑芯 + 紫/金电弧裂边, renderOrder = 16)
// ============================================================================

interface SpatialRiftSlot {
  active: boolean;
  age: number;
  duration: number;
  mesh: THREE.Mesh;
  mat: THREE.ShaderMaterial;
  baseScale: number;
}

class SpatialRiftSlashPool {
  public readonly group = new THREE.Group();
  private readonly geometry: THREE.BufferGeometry;
  private readonly slots: SpatialRiftSlot[] = [];
  private cursor = 0;

  private readonly tmpMid = new THREE.Vector3();
  private readonly tmpDir = new THREE.Vector3();
  private readonly tmpUp = new THREE.Vector3(0, 1, 0);
  private readonly tmpRight = new THREE.Vector3();
  private readonly tmpOrthoUp = new THREE.Vector3();
  private readonly tmpRotMat = new THREE.Matrix4();
  private readonly tmpQuat = new THREE.Quaternion();
  private readonly tmpRollQuat = new THREE.Quaternion();
  private readonly zAxis = new THREE.Vector3(0, 0, 1);

  constructor(capacity: number, renderOrder: number) {
    this.group.name = 'SpatialRiftSlashPool';
    this.geometry = this.createRiftSlashGeometry();

    for (let i = 0; i < capacity; i++) {
      const mat = new THREE.ShaderMaterial({
        uniforms: {
          uTime: { value: 0 },
          uProgress: { value: 0 },
          uSeed: { value: i * 3.71 + 1.13 },
          uColor: { value: new THREE.Color(0xb44cff) },
        },
        vertexShader: /* glsl */ `
          varying vec2 vUv;
          varying float vCamDist;

          void main() {
            vUv = uv;
            vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
            vCamDist = length(mvPos.xyz);
            gl_Position = projectionMatrix * mvPos;
          }
        `,
        fragmentShader: /* glsl */ `
          precision highp float;

          uniform float uTime;
          uniform float uProgress;
          uniform float uSeed;
          uniform vec3 uColor;

          varying vec2 vUv;
          varying float vCamDist;

          float hash21(vec2 p) {
            p = fract(p * vec2(127.1, 311.7));
            p += dot(p, p + 34.23);
            return fract(p.x * p.y);
          }

          float vNoise(vec2 p) {
            vec2 i = floor(p);
            vec2 f = fract(p);
            f = f * f * (3.0 - 2.0 * f);
            float a = hash21(i);
            float b = hash21(i + vec2(1.0, 0.0));
            float c = hash21(i + vec2(0.0, 1.0));
            float d = hash21(i + vec2(1.0, 1.0));
            return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
          }

          float fbm(vec2 p) {
            float v = 0.0;
            float a = 0.5;
            for (int i = 0; i < 3; i++) {
              v += a * vNoise(p);
              p *= 2.1;
              a *= 0.5;
            }
            return v;
          }

          void main() {
            // 近镜头平滑淡出，防止特写时空间裂隙贴脸穿帮
            float camFade = smoothstep(1.2, 2.5, vCamDist);
            if (camFade <= 0.005) discard;

            float along = sin(clamp(vUv.x, 0.0, 1.0) * 3.14159265);
            float tipTaper = pow(max(along, 0.0001), 0.55);
            float centerDist = abs(vUv.y - 0.5) * 2.0;

            // 瞬间撕裂张开 (前 8% 时长) -> 后半段锯齿碎裂消散 (0.55s)
            float openEnv = smoothstep(0.0, 0.08, uProgress);
            float fadeEnv = pow(max(1.0 - smoothstep(0.42, 1.0, uProgress), 0.0001), 1.35);
            float dissolveT = smoothstep(0.24, 1.0, uProgress);

            // 高频锯齿空间裂纹扰动
            float jagA = fbm(vec2(vUv.x * 16.0 - uTime * 11.0 + uSeed, vUv.y * 5.0 + uSeed)) - 0.5;
            float jagB = vNoise(vec2(vUv.x * 38.0 + uTime * 18.0, vUv.y * 12.0 + uSeed * 2.1)) - 0.5;
            float riftHalfW = max(0.02, (0.36 * tipTaper + jagA * 0.24 + jagB * 0.09) * openEnv * (1.0 - dissolveT * 0.62));

            // 空间碎裂晶格消散遮罩
            float shardCell = vNoise(vec2(vUv.x * 24.0 + uSeed * 3.7, vUv.y * 9.0 - uSeed * 1.9));
            float shatterMask = smoothstep(dissolveT * 1.18 - 0.22, dissolveT * 1.18 + 0.06, shardCell + (1.0 - centerDist) * 0.30);
            if (shatterMask <= 0.01) discard;

            // 1. 深黑虚空裂口核心（NormalBlending 深暗吸光黑芯，绝不糊成大白球！）
            float voidCore = 1.0 - smoothstep(riftHalfW * 0.68, riftHalfW * 1.02, centerDist);

            // 2. 裂口双侧高饱和锯齿电弧裂边（#b44cff 紫电 / #ff981a 炽金，线性硬帽 <= 2.05）
            float rimDelta = (centerDist - riftHalfW) * 11.5;
            float primaryRim = exp(-(rimDelta * rimDelta)) * tipTaper;
            float outerCorona = exp(-((centerDist - riftHalfW * 1.15) * 4.2) * ((centerDist - riftHalfW * 1.15) * 4.2)) * 0.36 * tipTaper;

            // 沿裂口狂躁跳动的锯齿闪电细丝
            float boltWave = abs(sin((vUv.x * 15.0 + jagA * 7.5 - uTime * 24.0) * 3.14159));
            float lightningVein = pow(max(1.0 - boltWave, 0.0001), 10.0) * smoothstep(0.95, 0.08, centerDist) * tipTaper;

            // 碎裂边缘微灼亮（消散时裂片边缘带电）
            float shatterEdge = smoothstep(0.04, 0.24, shatterMask) * (1.0 - smoothstep(0.24, 0.52, shatterMask)) * dissolveT;

            // 合成：中心深黑虚空 + 两侧高饱和锐利彩光 + 极细白金内刃丝（线性硬帽 <= 2.05）
            vec3 voidBlack = mix(vec3(0.010, 0.005, 0.018), uColor * 0.04, 0.25);
            vec3 electricRim = uColor * (primaryRim * 1.62 + outerCorona * 0.95 + lightningVein * 1.35 + shatterEdge * 1.15);
            vec3 razorWhite = mix(uColor, vec3(1.0, 0.97, 1.0), 0.62) * (pow(max(primaryRim, 0.0001), 3.4) * 1.10 + lightningVein * 0.55);

            vec3 col = mix(electricRim + razorWhite, voidBlack + razorWhite * 0.32, voidCore * 0.92);
            col = min(col, vec3(2.05));

            float alpha = clamp(
              max(voidCore * 0.94, (primaryRim * 0.95 + outerCorona + lightningVein * 0.85 + shatterEdge * 0.65)) *
              shatterMask * fadeEnv * camFade * openEnv,
              0.0,
              0.96
            );
            if (alpha <= 0.006) discard;

            gl_FragColor = vec4(col, alpha);
          }
        `,
        transparent: true,
        depthWrite: false,
        blending: THREE.NormalBlending,
        side: THREE.DoubleSide,
      });

      const mesh = new THREE.Mesh(this.geometry, mat);
      mesh.visible = false;
      mesh.frustumCulled = false;
      mesh.renderOrder = renderOrder;
      this.group.add(mesh);

      this.slots.push({
        active: false,
        age: 0,
        duration: 0.55,
        mesh,
        mat,
        baseScale: 1.0,
      });
    }
  }

  /** 构建 9.6m 巨型弯曲斜斩空间裂隙几何体（两端尖锐收口，中段带新月弧度） */
  private createRiftSlashGeometry(): THREE.BufferGeometry {
    const segs = 28;
    const vertCount = (segs + 1) * 2;
    const positions = new Float32Array(vertCount * 3);
    const uvs = new Float32Array(vertCount * 2);
    const indices: number[] = [];

    const totalLen = 9.6;
    const maxHalfH = 0.92;
    const arcDepth = 1.45;

    for (let i = 0; i <= segs; i++) {
      const u = i / segs;
      const x = (u - 0.5) * totalLen;
      const arc = Math.sin(u * Math.PI);
      const z = arc * arcDepth - arcDepth * 0.38;
      const halfH = maxHalfH * Math.pow(Math.max(arc, 0.0001), 0.58);

      const vi = i * 2;
      positions[vi * 3] = x;
      positions[vi * 3 + 1] = -halfH;
      positions[vi * 3 + 2] = z;
      uvs[vi * 2] = u;
      uvs[vi * 2 + 1] = 0;

      positions[(vi + 1) * 3] = x;
      positions[(vi + 1) * 3 + 1] = halfH;
      positions[(vi + 1) * 3 + 2] = z;
      uvs[(vi + 1) * 2] = u;
      uvs[(vi + 1) * 2 + 1] = 1;

      if (i < segs) {
        const a = vi;
        const b = vi + 1;
        const c = vi + 2;
        const d = vi + 3;
        indices.push(a, b, c, b, d, c);
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    geo.setIndex(indices);
    return geo;
  }

  public spawn(
    origin: ReadonlyVec3,
    target: ReadonlyVec3,
    colorHex: number,
    scale = 1.0,
  ): void {
    const s = this.slots[this.cursor];
    this.cursor = (this.cursor + 1) % this.slots.length;

    const clampedScale = Math.max(0.84, Math.min(1.22, scale));
    s.active = true;
    s.age = 0;
    s.duration = 0.55;
    s.baseScale = clampedScale;

    this.tmpDir.set(target.x - origin.x, target.y - origin.y, target.z - origin.z);
    if (this.tmpDir.lengthSq() < 1e-5) {
      this.tmpDir.set(0, 0, 1);
    } else {
      this.tmpDir.normalize();
    }

    // 中点偏向目标一侧，抬高至胸腰斩击平面，确保特写镜头中巨刃斜斩完整入画
    this.tmpMid.set(
      THREE.MathUtils.lerp(origin.x, target.x, 0.56),
      Math.max(1.55, THREE.MathUtils.lerp(origin.y, target.y, 0.55) + 0.15),
      THREE.MathUtils.lerp(origin.z, target.z, 0.56),
    );

    // 构造正交基使裂隙弧面正面朝向攻击方向，再叠加 32°~46° 斜斩滚转角
    this.tmpRight.crossVectors(this.tmpUp, this.tmpDir);
    if (this.tmpRight.lengthSq() < 1e-5) {
      this.tmpRight.set(1, 0, 0);
    } else {
      this.tmpRight.normalize();
    }
    this.tmpOrthoUp.crossVectors(this.tmpDir, this.tmpRight).normalize();
    this.tmpRotMat.makeBasis(this.tmpRight, this.tmpOrthoUp, this.tmpDir);
    this.tmpQuat.setFromRotationMatrix(this.tmpRotMat);

    const slashSign = this.cursor % 2 === 0 ? 1 : -1;
    const rollAngle = slashSign * (0.56 + Math.random() * 0.24);
    this.tmpRollQuat.setFromAxisAngle(this.zAxis, rollAngle);
    this.tmpQuat.multiply(this.tmpRollQuat);

    s.mesh.visible = true;
    s.mesh.position.copy(this.tmpMid);
    s.mesh.quaternion.copy(this.tmpQuat);
    s.mesh.scale.set(clampedScale, clampedScale, clampedScale);

    (s.mat.uniforms.uColor.value as THREE.Color).setHex(colorHex);
    s.mat.uniforms.uProgress.value = 0;
    s.mat.uniforms.uSeed.value = Math.random() * 20.0;
  }

  public update(dt: number, elapsedTime: number): void {
    for (let i = 0; i < this.slots.length; i++) {
      const s = this.slots[i];
      if (!s.active) continue;

      s.age += dt;
      if (s.age >= s.duration) {
        s.active = false;
        s.mesh.visible = false;
        continue;
      }

      const t = s.age / s.duration;
      // 极速劈开延展（8% 瞬间张满，随后微幅扩裂后定格碎散）
      const stretch = s.baseScale * (0.65 + 0.42 * Math.min(1.0, t / 0.10) + t * 0.08);
      s.mesh.scale.set(stretch, s.baseScale * (1.0 + t * 0.12), s.baseScale);
      s.mat.uniforms.uTime.value = elapsedTime;
      s.mat.uniforms.uProgress.value = t;
    }
  }

  public clear(): void {
    for (let i = 0; i < this.slots.length; i++) {
      this.slots[i].active = false;
      this.slots[i].mesh.visible = false;
    }
  }

  public dispose(): void {
    this.geometry.dispose();
    for (let i = 0; i < this.slots.length; i++) {
      this.slots[i].mat.dispose();
    }
  }
}

// ============================================================================
// 8C. 停机坪永久焦坑裂纹 / 犁地熔融拖痕贴花池 (FloorScorchDecalPool, 24 实例, y = 0.022, renderOrder = 2)
// ============================================================================

interface FloorScorchSlot {
  active: boolean;
  px: number;
  pz: number;
  yaw: number;
  radius: number;
  mode: number; // 0 = crater, 1 = skid
  age: number;
  coolDuration: number; // crater 2.8s, skid 1.6s
  heat: number;
  flash: number;
  seed: number;
  r: number;
  g: number;
  b: number;
}

class FloorScorchDecalPool {
  public readonly mesh: THREE.InstancedMesh;
  private readonly slots: FloorScorchSlot[] = [];
  private readonly modeArray: Float32Array;
  private readonly heatArray: Float32Array;
  private readonly flashArray: Float32Array;
  private readonly seedArray: Float32Array;
  private readonly colorArray: Float32Array;
  private readonly modeAttr: THREE.InstancedBufferAttribute;
  private readonly heatAttr: THREE.InstancedBufferAttribute;
  private readonly flashAttr: THREE.InstancedBufferAttribute;
  private readonly seedAttr: THREE.InstancedBufferAttribute;
  private readonly colorAttr: THREE.InstancedBufferAttribute;
  private cursor = 0;

  private readonly tmpPos = new THREE.Vector3();
  private readonly tmpQuat = new THREE.Quaternion();
  private readonly tmpScale = new THREE.Vector3();
  private readonly tmpMat = new THREE.Matrix4();
  private readonly upAxis = new THREE.Vector3(0, 1, 0);

  constructor(capacity: number, renderOrder: number) {
    const geo = new THREE.PlaneGeometry(2.0, 2.0);
    geo.rotateX(-Math.PI * 0.5);

    this.modeArray = new Float32Array(capacity);
    this.heatArray = new Float32Array(capacity);
    this.flashArray = new Float32Array(capacity);
    this.seedArray = new Float32Array(capacity);
    this.colorArray = new Float32Array(capacity * 3);

    this.modeAttr = new THREE.InstancedBufferAttribute(this.modeArray, 1);
    this.heatAttr = new THREE.InstancedBufferAttribute(this.heatArray, 1);
    this.flashAttr = new THREE.InstancedBufferAttribute(this.flashArray, 1);
    this.seedAttr = new THREE.InstancedBufferAttribute(this.seedArray, 1);
    this.colorAttr = new THREE.InstancedBufferAttribute(this.colorArray, 3);

    geo.setAttribute('aMode', this.modeAttr);
    geo.setAttribute('aHeat', this.heatAttr);
    geo.setAttribute('aFlash', this.flashAttr);
    geo.setAttribute('aSeed', this.seedAttr);
    geo.setAttribute('aColor', this.colorAttr);

    const mat = new THREE.ShaderMaterial({
      vertexShader: /* glsl */ `
        attribute float aMode;
        attribute float aHeat;
        attribute float aFlash;
        attribute float aSeed;
        attribute vec3 aColor;

        varying vec2 vUv;
        varying float vMode;
        varying float vHeat;
        varying float vFlash;
        varying float vSeed;
        varying vec3 vColor;

        void main() {
          vUv = uv;
          vMode = aMode;
          vHeat = aHeat;
          vFlash = aFlash;
          vSeed = aSeed;
          vColor = aColor;
          vec4 worldPos = instanceMatrix * vec4(position, 1.0);
          gl_Position = projectionMatrix * modelViewMatrix * worldPos;
        }
      `,
      fragmentShader: /* glsl */ `
        precision highp float;

        varying vec2 vUv;
        varying float vMode;
        varying float vHeat;
        varying float vFlash;
        varying float vSeed;
        varying vec3 vColor;

        float hash21(vec2 p) {
          p = fract(p * vec2(127.1, 311.7));
          p += dot(p, p + 34.23);
          return fract(p.x * p.y);
        }

        float vNoise(vec2 p) {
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
          vec2 p = vUv * 2.0 - 1.0;

          if (vMode < 0.5) {
            // === CRATER：焦黑坑芯 + 锯齿辐射混凝土裂纹（软羽化、透明度严格 <= 0.56 不盖死双白环）===
            float r = length(p);
            if (r > 1.0) discard;

            float ang = r > 1e-4 ? atan(p.y, p.x) : 0.0;
            float nRough = vNoise(p * 4.8 + vec2(vSeed * 3.1, -vSeed * 2.3));
            float nFine = vNoise(p * 11.5 + vec2(-vSeed * 1.7, vSeed * 4.2));

            // 边缘径向软羽化，确保与湿润停机坪自然融合
            float radialFeather = smoothstep(0.98, 0.34, r);
            float scorchCore = smoothstep(0.84, 0.14, r + (nRough - 0.5) * 0.24) * radialFeather;

            // 9 道有机锯齿辐射混凝土裂纹
            float spokes = 9.0;
            float sectorAng = ang + vSeed * 1.7 + (nRough - 0.5) * 0.48 + (nFine - 0.5) * 0.18;
            float rayDist = abs(sin(sectorAng * spokes * 0.5)) * max(r, 0.08);
            float crackWidth = mix(0.045, 0.014, r);
            float crackLine = (1.0 - smoothstep(crackWidth * 0.35, crackWidth, rayDist)) *
                              smoothstep(0.94, 0.52, r) *
                              smoothstep(0.04, 0.14, r);
            // 中圈环形崩裂纹
            float ringCrack = (1.0 - smoothstep(0.015, 0.042, abs(r - (0.36 + (nRough - 0.5) * 0.12)))) *
                              smoothstep(0.2, 0.8, nFine);

            float cracks = clamp(max(crackLine, ringCrack * 0.85), 0.0, 1.0);
            float darkAlpha = clamp((scorchCore * 0.44 + cracks * 0.56) * radialFeather, 0.0, 0.56);
            if (darkAlpha <= 0.005) discard;

            float isCold = smoothstep(0.05, 0.25, vColor.b - vColor.r) * smoothstep(0.0, 0.12, vColor.g - vColor.r);
            vec3 charBase = mix(
              vec3(0.016, 0.020, 0.028),
              vec3(0.045, 0.11, 0.22),
              isCold
            ) * (0.75 + 0.5 * nFine);
            vec3 col = charBase;

            // 初生 2.8s 内仅限极细裂纹深处透出炽热余温或极冻寒芒（稳态 <= 1.45，前 0.4s 瞬峰 <= 1.75）
            if (vHeat > 0.005) {
              float thinCrack = pow(max(cracks, 0.0001), 2.0) * smoothstep(0.78, 0.10, r);
              float peakCap = mix(1.45, 1.75, vFlash);
              vec3 warmMolten = mix(vec3(1.38, 0.44, 0.06), vColor * 1.28, 0.38);
              vec3 coldFrost = mix(vec3(0.42, 0.92, 1.45), vColor * 1.32, 0.45);
              vec3 molten = mix(warmMolten, coldFrost, isCold);
              vec3 hotGlow = min(molten * (0.92 + 0.38 * vFlash), vec3(peakCap));
              col = mix(charBase, hotGlow, clamp(thinCrack * vHeat * 1.15, 0.0, 1.0));
            }

            gl_FragColor = vec4(col, darkAlpha);
          } else {
            // === SKID：双轨犁地焦黑拖痕（透明度严格 <= 0.48，初生 1.6s 窄槽余烬）===
            float endFade = smoothstep(1.0, 0.58, abs(p.y)) * smoothstep(1.0, 0.72, abs(p.x));
            if (endFade <= 0.005) discard;

            float scrapeNoise = vNoise(vec2(p.x * 10.0 + vSeed, p.y * 6.5 - vSeed * 2.1));
            float wobble = (scrapeNoise - 0.5) * 0.08;
            // 双脚金属靴底平行的两道混凝土刮痕
            float trackL = exp(-((p.x + 0.28 + wobble) * 7.8) * ((p.x + 0.28 + wobble) * 7.8));
            float trackR = exp(-((p.x - 0.28 - wobble) * 7.8) * ((p.x - 0.28 - wobble) * 7.8));
            float tracks = clamp(max(trackL, trackR), 0.0, 1.0);
            float streakTex = 0.55 + 0.45 * vNoise(vec2(p.x * 24.0, p.y * 4.0 + vSeed));

            float darkAlpha = clamp(tracks * streakTex * endFade * 0.48, 0.0, 0.48);
            if (darkAlpha <= 0.005) discard;

            vec3 charBase = vec3(0.018, 0.022, 0.030);
            vec3 col = charBase;

            if (vHeat > 0.005) {
              float narrowGroove = pow(max(tracks, 0.0001), 2.8) * streakTex;
              float peakCap = mix(1.45, 1.75, vFlash);
              vec3 ember = min(vec3(1.42, 0.46, 0.06) * (0.90 + 0.36 * vFlash), vec3(peakCap));
              col = mix(charBase, ember, clamp(narrowGroove * vHeat, 0.0, 1.0));
            }

            gl_FragColor = vec4(col, darkAlpha);
          }
        }
      `,
      transparent: true,
      depthWrite: false,
      blending: THREE.NormalBlending,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });

    this.mesh = new THREE.InstancedMesh(geo, mat, capacity);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = renderOrder;

    this.tmpMat.makeScale(0, 0, 0);
    for (let i = 0; i < capacity; i++) {
      this.mesh.setMatrixAt(i, this.tmpMat);
      this.slots.push({
        active: false,
        px: 0,
        pz: 0,
        yaw: 0,
        radius: 2.2,
        mode: 0,
        age: 0,
        coolDuration: 2.8,
        heat: 0,
        flash: 0,
        seed: 0,
        r: 1.0,
        g: 0.52,
        b: 0.10,
      });
    }
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  public spawn(
    pos: ReadonlyVec3,
    kind: 'crater' | 'skid',
    color: THREE.Color,
    radius = 2.6,
    yaw = 0,
  ): void {
    // 坐标夹紧在 r <= 16.2m 混凝土停机坪安全区内，杜绝悬空出边
    let px = pos.x;
    let pz = pos.z;
    const rSq = px * px + pz * pz;
    const maxR = 16.2;
    if (rSq > maxR * maxR) {
      const inv = maxR / Math.sqrt(rSq);
      px *= inv;
      pz *= inv;
    }

    // 去重防中圈叠死黑：新坑距已有活跃坑 < 1.0m 直接覆写旧槽
    let slotIdx = -1;
    for (let i = 0; i < this.slots.length; i++) {
      const existing = this.slots[i];
      if (!existing.active) continue;
      const dx = existing.px - px;
      const dz = existing.pz - pz;
      if (dx * dx + dz * dz < 1.0) {
        slotIdx = i;
        break;
      }
    }
    if (slotIdx < 0) {
      slotIdx = this.cursor;
      this.cursor = (this.cursor + 1) % this.slots.length;
    }

    const s = this.slots[slotIdx];
    const isSkid = kind === 'skid';
    const clampedRadius = Math.max(1.0, Math.min(4.2, radius));

    s.active = true;
    s.px = px;
    s.pz = pz;
    s.yaw = yaw;
    s.radius = clampedRadius;
    s.mode = isSkid ? 1.0 : 0.0;
    s.age = 0;
    s.coolDuration = isSkid ? 1.6 : 2.8;
    s.heat = 1.0;
    s.flash = 1.0;
    s.seed = Math.random() * 12.0;
    s.r = color.r;
    s.g = color.g;
    s.b = color.b;

    this.tmpPos.set(px, 0.022, pz);
    this.tmpQuat.setFromAxisAngle(this.upAxis, yaw);
    if (isSkid) {
      this.tmpScale.set(clampedRadius * 0.58, 1.0, clampedRadius * 1.48);
    } else {
      this.tmpScale.set(clampedRadius, 1.0, clampedRadius);
    }
    this.tmpMat.compose(this.tmpPos, this.tmpQuat, this.tmpScale);
    this.mesh.setMatrixAt(slotIdx, this.tmpMat);

    this.modeArray[slotIdx] = s.mode;
    this.heatArray[slotIdx] = 1.0;
    this.flashArray[slotIdx] = 1.0;
    this.seedArray[slotIdx] = s.seed;
    const ci = slotIdx * 3;
    this.colorArray[ci] = s.r;
    this.colorArray[ci + 1] = s.g;
    this.colorArray[ci + 2] = s.b;

    this.mesh.instanceMatrix.needsUpdate = true;
    this.modeAttr.needsUpdate = true;
    this.heatAttr.needsUpdate = true;
    this.flashAttr.needsUpdate = true;
    this.seedAttr.needsUpdate = true;
    this.colorAttr.needsUpdate = true;
  }

  public update(dt: number): void {
    let heatDirty = false;
    let flashDirty = false;

    for (let i = 0; i < this.slots.length; i++) {
      const s = this.slots[i];
      if (!s.active) continue;
      // 冷却完毕的焦坑/拖痕永久保留至 reset()，不再每帧上传属性省带宽
      if (s.heat <= 0 && s.flash <= 0) continue;

      s.age += dt;
      if (s.heat > 0) {
        const nextHeat = Math.max(0, 1.0 - s.age / s.coolDuration);
        s.heat = nextHeat * nextHeat;
        this.heatArray[i] = s.heat;
        heatDirty = true;
      }
      if (s.flash > 0) {
        const nextFlash = Math.max(0, 1.0 - s.age / 0.40);
        s.flash = nextFlash * nextFlash;
        this.flashArray[i] = s.flash;
        flashDirty = true;
      }
    }

    if (heatDirty) {
      this.heatAttr.needsUpdate = true;
    }
    if (flashDirty) {
      this.flashAttr.needsUpdate = true;
    }
  }

  public clear(): void {
    this.tmpMat.makeScale(0, 0, 0);
    for (let i = 0; i < this.slots.length; i++) {
      const s = this.slots[i];
      s.active = false;
      s.heat = 0;
      s.flash = 0;
      this.heatArray[i] = 0;
      this.flashArray[i] = 0;
      this.mesh.setMatrixAt(i, this.tmpMat);
    }
    this.cursor = 0;
    this.mesh.instanceMatrix.needsUpdate = true;
    this.heatAttr.needsUpdate = true;
    this.flashAttr.needsUpdate = true;
  }

  public dispose(): void {
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
  }
}

// ============================================================================
// 9. 其它对象池结构体（光束、单拳蓄能、弹丸、剑气、残影、冲击波、点光源）
// ============================================================================

interface BeamSlot {
  active: boolean;
  age: number;
  duration: number;
  baseRadius: number;
  group: THREE.Group;
  cylinder: THREE.Mesh;
  mat: THREE.ShaderMaterial;
  startCap: THREE.Mesh;
  endCap: THREE.Mesh;
  capMat: THREE.MeshBasicMaterial;
}

interface EnergyWaveSlot {
  active: boolean;
  age: number;
  duration: number;
  speed: number;
  dir: THREE.Vector3;
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  baseColor: THREE.Color;
}

interface ProjectileSlot {
  active: boolean;
  logicId: number;
  px: number;
  py: number;
  pz: number;
  vx: number;
  vy: number;
  vz: number;
  radius: number;
  length: number;
  r: number;
  g: number;
  b: number;
}

interface AfterimageSlot {
  active: boolean;
  age: number;
  maxAge: number;
  px: number;
  py: number;
  pz: number;
  yaw: number;
  pitch: number;
  r: number;
  g: number;
  b: number;
}

interface ShockwaveSlot {
  active: boolean;
  realTime: boolean;
  age: number;
  duration: number;
  maxRadius: number;
  pos: THREE.Vector3;
  quat: THREE.Quaternion;
  r: number;
  g: number;
  b: number;
}

interface DynamicLightSlot {
  light: THREE.PointLight;
  age: number;
  duration: number;
  peakIntensity: number;
}

interface ChargeVisual {
  group: THREE.Group;
  ringMeshA: THREE.Mesh;
  ringMeshB: THREE.Mesh;
  ringMat: THREE.ShaderMaterial;
  lastSparkTime: number;
  lastLightTime: number;
  active: boolean;
}

// ============================================================================
// 9B. v5.5 结构化 3D 几何特效池 (H1-H8: 零改色复用, 严格防白屏过曝, 零 GC)
// ============================================================================

/** 轻量无依赖几何合并工具（合并非索引 position/normal，用于复合玄武岩刺、堡垒装甲板与星盘刻度） */
function mergeSimpleGeometries(geos: THREE.BufferGeometry[]): THREE.BufferGeometry {
  let totalVerts = 0;
  const nonIndexed: THREE.BufferGeometry[] = geos.map((g) => {
    const src = g.index ? g.toNonIndexed() : g;
    if (!src.attributes.normal) src.computeVertexNormals();
    totalVerts += src.attributes.position.count;
    return src;
  });

  const positions = new Float32Array(totalVerts * 3);
  const normals = new Float32Array(totalVerts * 3);
  let offset = 0;
  for (let i = 0; i < nonIndexed.length; i++) {
    const src = nonIndexed[i];
    const pos = src.attributes.position as THREE.BufferAttribute;
    const norm = src.attributes.normal as THREE.BufferAttribute;
    positions.set(pos.array as Float32Array, offset);
    normals.set(norm.array as Float32Array, offset);
    offset += pos.count * 3;
    if (src !== geos[i]) src.dispose();
    geos[i].dispose();
  }

  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  return out;
}

// ----------------------------------------------------------------------------
// H1. CrescentRibbonPool — 双层锐利新月刀光弧带池 (暗墨 NormalBlending 外缘 + 窄亮 Additive 核心)
// ----------------------------------------------------------------------------

interface CrescentRibbonSlot {
  active: boolean;
  realTime: boolean;
  delay: number;
  age: number;
  duration: number;
  spinSpeed: number;
  baseSpin: number;
  group: THREE.Group;
  inkMesh: THREE.Mesh;
  coreMesh: THREE.Mesh;
  inkMat: THREE.ShaderMaterial;
  coreMat: THREE.ShaderMaterial;
}

class CrescentRibbonPool {
  public readonly group = new THREE.Group();
  private readonly geometry: THREE.BufferGeometry;
  private readonly slots: CrescentRibbonSlot[] = [];
  private cursor = 0;

  constructor(capacity: number) {
    this.group.name = 'CrescentRibbonPool';
    this.geometry = this.createUnitArcGrid(40);

    const vertexShader = /* glsl */ `
      uniform float uArcSweep;
      uniform float uArcOffset;
      uniform float uSpinAngle;
      uniform float uRadius;
      uniform float uWidth;
      uniform float uCamber;

      varying vec2 vUv;
      varying float vCamDist;

      void main() {
        vUv = uv;
        float u = clamp(uv.x, 0.0, 1.0);
        float v = clamp(uv.y, 0.0, 1.0);
        float sinU = sin(u * 3.14159265);
        float taper = pow(max(sinU, 0.0001), 0.62) * mix(0.62, 1.18, smoothstep(0.08, 0.88, u));
        float ang = (u - 0.5) * uArcSweep + uArcOffset + uSpinAngle;
        float rLocal = max(0.05, uRadius + (v - 0.36) * uWidth * taper);
        float y = (v - 0.5) * uWidth * uCamber * sinU;
        vec3 localPos = vec3(sin(ang) * rLocal, y, cos(ang) * rLocal);

        vec4 mvPos = modelViewMatrix * vec4(localPos, 1.0);
        vCamDist = length(mvPos.xyz);
        gl_Position = projectionMatrix * mvPos;
      }
    `;

    for (let i = 0; i < capacity; i++) {
      const inkMat = new THREE.ShaderMaterial({
        uniforms: {
          uArcSweep: { value: Math.PI },
          uArcOffset: { value: 0 },
          uSpinAngle: { value: 0 },
          uRadius: { value: 2.5 },
          uWidth: { value: 0.6 },
          uCamber: { value: 0.14 },
          uProgress: { value: 0 },
          uTime: { value: 0 },
          uSeed: { value: i * 1.93 + 0.5 },
          uColor: { value: new THREE.Color(0xc8a4ff) },
        },
        vertexShader,
        fragmentShader: /* glsl */ `
          precision highp float;
          uniform float uProgress;
          uniform float uTime;
          uniform float uSeed;
          uniform vec3 uColor;
          varying vec2 vUv;
          varying float vCamDist;

          float hash21(vec2 p) {
            p = fract(p * vec2(127.1, 311.7));
            p += dot(p, p + 34.23);
            return fract(p.x * p.y);
          }

          float vNoise(vec2 p) {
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
            float camFade = smoothstep(0.65, 1.85, vCamDist);
            if (camFade <= 0.005) discard;

            float u = vUv.x;
            float v = vUv.y;

            // 快速鞭抽展开 (首帧即具锐利刀锋，0..0.14 全弧成型)，后段锯齿追尾消散
            float head = min(1.26, 0.28 + uProgress / 0.14);
            float tail = smoothstep(0.28, 1.0, uProgress) * 1.15;
            float sweep = smoothstep(tail - 0.18, tail + 0.05, u) * (1.0 - smoothstep(head - 0.08, head + 0.03, u));
            if (sweep <= 0.005) discard;

            float nStreak = vNoise(vec2(u * 20.0 - uTime * 9.0 + uSeed, v * 12.0));
            float endTaper = smoothstep(0.0, 0.06, u) * smoothstep(1.0, 0.90, u);
            float crossMask = smoothstep(0.08, 0.34, v) * smoothstep(1.0, 0.92, v);
            float razorEdge = smoothstep(0.56, 0.88, v);
            float windCut = 0.56 + 0.44 * sin(v * 34.0 + u * 9.0 + nStreak * 3.0);

            float dissolveFade = pow(max(1.0 - smoothstep(0.45, 1.0, uProgress), 0.0001), 1.35);
            float alpha = clamp(sweep * endTaper * crossMask * (0.48 + 0.52 * max(razorEdge, windCut * 0.7)) * dissolveFade * camFade * 0.84, 0.0, 0.84);
            if (alpha <= 0.01) discard;

            // 暗墨外缘 + 极淡主题色渗染，确保在珍珠白甲与亮天空前都有凌厉动漫刀锋剪影
            vec3 darkInk = mix(vec3(0.014, 0.016, 0.026), uColor * 0.18, 0.30);
            vec3 accentRim = uColor * 0.52;
            vec3 col = mix(darkInk, accentRim, razorEdge * (1.0 - smoothstep(0.82, 0.98, v)) * 0.55);
            gl_FragColor = vec4(col, alpha);
          }
        `,
        transparent: true,
        depthWrite: false,
        blending: THREE.NormalBlending,
        side: THREE.DoubleSide,
      });

      const coreMat = new THREE.ShaderMaterial({
        uniforms: {
          uArcSweep: { value: Math.PI },
          uArcOffset: { value: 0 },
          uSpinAngle: { value: 0 },
          uRadius: { value: 2.5 },
          uWidth: { value: 0.6 },
          uCamber: { value: 0.14 },
          uProgress: { value: 0 },
          uTime: { value: 0 },
          uSeed: { value: i * 1.93 + 0.5 },
          uColor: { value: new THREE.Color(0xc8a4ff) },
        },
        vertexShader,
        fragmentShader: /* glsl */ `
          precision highp float;
          uniform float uProgress;
          uniform float uTime;
          uniform float uSeed;
          uniform vec3 uColor;
          varying vec2 vUv;
          varying float vCamDist;

          void main() {
            float camFade = smoothstep(0.65, 1.85, vCamDist);
            if (camFade <= 0.005) discard;

            float u = vUv.x;
            float v = vUv.y;

            float head = min(1.26, 0.28 + uProgress / 0.12);
            float tail = smoothstep(0.24, 1.0, uProgress) * 1.18;
            float sweep = smoothstep(tail - 0.14, tail + 0.04, u) * (1.0 - smoothstep(head - 0.06, head + 0.03, u));
            if (sweep <= 0.005) discard;

            // 极窄锋利刀刃亮芯 (绝非粗胖光肠!)
            float dOuter = (v - 0.80) * 11.5;
            float dRazor = (v - 0.84) * 28.0;
            float dWake = (v - 0.44) * 8.0;
            float coreBand = exp(-(dOuter * dOuter));
            float whiteFil = exp(-(dRazor * dRazor));
            float wakeHair = exp(-(dWake * dWake)) * 0.28 * (0.5 + 0.5 * sin(u * 28.0 - uTime * 22.0 + uSeed));

            float endTaper = smoothstep(0.0, 0.05, u) * smoothstep(1.0, 0.90, u);
            float fade = pow(max(1.0 - smoothstep(0.32, 1.0, uProgress), 0.0001), 1.45);
            float mask = (coreBand * 0.88 + whiteFil * 0.95 + wakeHair) * sweep * endTaper * fade * camFade;
            if (mask <= 0.008) discard;

            vec3 col = uColor * (coreBand * 1.35 + wakeHair * 0.9) + mix(uColor, vec3(1.0, 0.98, 1.0), 0.72) * whiteFil * 1.55;
            col = min(col, vec3(1.65));
            float alpha = clamp(mask * 0.68, 0.0, 0.68);
            gl_FragColor = vec4(col * alpha, alpha);
          }
        `,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
      });

      const grp = new THREE.Group();
      grp.visible = false;
      const inkMesh = new THREE.Mesh(this.geometry, inkMat);
      inkMesh.frustumCulled = false;
      inkMesh.renderOrder = 15;
      const coreMesh = new THREE.Mesh(this.geometry, coreMat);
      coreMesh.frustumCulled = false;
      coreMesh.renderOrder = 16;
      grp.add(inkMesh, coreMesh);
      this.group.add(grp);

      this.slots.push({
        active: false,
        realTime: false,
        delay: 0,
        age: 0,
        duration: 0.30,
        spinSpeed: 0,
        baseSpin: 0,
        group: grp,
        inkMesh,
        coreMesh,
        inkMat,
        coreMat,
      });
    }
  }

  private createUnitArcGrid(segs: number): THREE.BufferGeometry {
    const vertCount = (segs + 1) * 2;
    const positions = new Float32Array(vertCount * 3);
    const uvs = new Float32Array(vertCount * 2);
    const indices: number[] = [];
    for (let i = 0; i <= segs; i++) {
      const u = i / segs;
      const vi = i * 2;
      positions[vi * 3] = u;
      positions[vi * 3 + 1] = 0;
      positions[vi * 3 + 2] = 0;
      uvs[vi * 2] = u;
      uvs[vi * 2 + 1] = 0;
      positions[(vi + 1) * 3] = u;
      positions[(vi + 1) * 3 + 1] = 1;
      positions[(vi + 1) * 3 + 2] = 0;
      uvs[(vi + 1) * 2] = u;
      uvs[(vi + 1) * 2 + 1] = 1;
      if (i < segs) {
        const a = vi;
        indices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    geo.setIndex(indices);
    return geo;
  }

  public spawn(params: {
    px: number;
    py: number;
    pz: number;
    quat: THREE.Quaternion;
    radius: number;
    width: number;
    arcSweepRad: number;
    colorHex: number;
    duration?: number;
    spinSpeed?: number;
    baseSpin?: number;
    arcOffset?: number;
    camber?: number;
    delay?: number;
    realTime?: boolean;
  }): void {
    const s = this.slots[this.cursor];
    this.cursor = (this.cursor + 1) % this.slots.length;

    s.active = true;
    s.realTime = params.realTime ?? false;
    s.delay = params.delay ?? 0;
    s.age = 0;
    s.duration = Math.max(0.10, params.duration ?? 0.30);
    s.spinSpeed = params.spinSpeed ?? 0;
    s.baseSpin = params.baseSpin ?? 0;

    s.group.position.set(params.px, params.py, params.pz);
    s.group.quaternion.copy(params.quat);
    s.group.visible = s.delay <= 0;

    const arc = Math.min(Math.PI * 1.98, Math.max(0.7, params.arcSweepRad));
    const offset = params.arcOffset ?? 0;
    const camber = params.camber ?? 0.14;
    const seed = Math.random() * 20.0;

    s.inkMat.uniforms.uArcSweep.value = arc;
    s.inkMat.uniforms.uArcOffset.value = offset;
    s.inkMat.uniforms.uSpinAngle.value = s.baseSpin;
    s.inkMat.uniforms.uRadius.value = params.radius;
    s.inkMat.uniforms.uWidth.value = params.width;
    s.inkMat.uniforms.uCamber.value = camber;
    s.inkMat.uniforms.uProgress.value = 0;
    s.inkMat.uniforms.uSeed.value = seed;
    (s.inkMat.uniforms.uColor.value as THREE.Color).setHex(params.colorHex);

    s.coreMat.uniforms.uArcSweep.value = arc;
    s.coreMat.uniforms.uArcOffset.value = offset;
    s.coreMat.uniforms.uSpinAngle.value = s.baseSpin;
    s.coreMat.uniforms.uRadius.value = params.radius;
    s.coreMat.uniforms.uWidth.value = params.width;
    s.coreMat.uniforms.uCamber.value = camber;
    s.coreMat.uniforms.uProgress.value = 0;
    s.coreMat.uniforms.uSeed.value = seed;
    (s.coreMat.uniforms.uColor.value as THREE.Color).setHex(params.colorHex);
  }

  public update(
    dt: number,
    elapsedTime: number,
    realDt = dt,
    realElapsedTime = elapsedTime,
  ): void {
    for (let i = 0; i < this.slots.length; i++) {
      const s = this.slots[i];
      if (!s.active) continue;
      const stepDt = s.realTime ? realDt : dt;
      const timeVal = s.realTime ? realElapsedTime : elapsedTime;
      if (s.delay > 0) {
        s.delay -= stepDt;
        if (s.delay <= 0) {
          s.delay = 0;
          s.group.visible = true;
        } else {
          continue;
        }
      }
      s.age += stepDt;
      if (s.age >= s.duration) {
        s.active = false;
        s.realTime = false;
        s.group.visible = false;
        continue;
      }
      const t = s.age / s.duration;
      const spin = s.baseSpin + s.spinSpeed * s.age;
      s.inkMat.uniforms.uProgress.value = t;
      s.inkMat.uniforms.uSpinAngle.value = spin;
      s.inkMat.uniforms.uTime.value = timeVal;
      s.coreMat.uniforms.uProgress.value = t;
      s.coreMat.uniforms.uSpinAngle.value = spin;
      s.coreMat.uniforms.uTime.value = timeVal;
    }
  }

  public clear(): void {
    for (let i = 0; i < this.slots.length; i++) {
      this.slots[i].active = false;
      this.slots[i].realTime = false;
      this.slots[i].delay = 0;
      this.slots[i].group.visible = false;
    }
  }

  public dispose(): void {
    this.geometry.dispose();
    for (let i = 0; i < this.slots.length; i++) {
      this.slots[i].inkMat.dispose();
      this.slots[i].coreMat.dispose();
    }
  }
}

// ----------------------------------------------------------------------------
// H2. ShockConePool — 槽纹音爆长矛锥 / 8棱活塞锥 / 推土V型楔 + 3道同心阶梯马赫环
// ----------------------------------------------------------------------------

type ShockConeMode = 'fluted' | 'piston' | 'wedge' | 'rings_only';

interface ShockConeSlot {
  active: boolean;
  delay: number;
  age: number;
  duration: number;
  mode: ShockConeMode;
  length: number;
  radius: number;
  expandRate: number;
  group: THREE.Group;
  flutedMesh: THREE.Mesh;
  pistonMesh: THREE.Mesh;
  wedgeMesh: THREE.Mesh;
  rings: THREE.Mesh[];
  coneMat: THREE.ShaderMaterial;
  ringMat: THREE.ShaderMaterial;
}

class ShockConePool {
  public readonly group = new THREE.Group();
  private readonly flutedGeo: THREE.BufferGeometry;
  private readonly pistonGeo: THREE.BufferGeometry;
  private readonly wedgeGeo: THREE.BufferGeometry;
  private readonly ringGeo: THREE.BufferGeometry;
  private readonly slots: ShockConeSlot[] = [];
  private cursor = 0;

  constructor(capacity: number) {
    this.group.name = 'ShockConePool';
    this.flutedGeo = this.createFlutedTunnelGeo();
    this.pistonGeo = this.createPistonConeGeo();
    this.wedgeGeo = this.createBulldozerWedgeGeo();
    this.ringGeo = new THREE.TorusGeometry(1.0, 0.019, 8, 40);

    for (let i = 0; i < capacity; i++) {
      const coneMat = new THREE.ShaderMaterial({
        uniforms: {
          uProgress: { value: 0 },
          uTime: { value: 0 },
          uColor: { value: new THREE.Color(0x00f0ff) },
          uFluted: { value: 1.0 },
        },
        vertexShader: /* glsl */ `
          varying vec2 vUv;
          varying vec3 vViewNormal;
          varying vec3 vViewDir;
          varying float vCamDist;
          void main() {
            vUv = uv;
            vec3 vn = normalMatrix * normal;
            vViewNormal = length(vn) > 1e-5 ? normalize(vn) : vec3(0.0, 0.0, 1.0);
            vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
            vCamDist = length(mvPos.xyz);
            vec3 vd = -mvPos.xyz;
            vViewDir = length(vd) > 1e-5 ? normalize(vd) : vec3(0.0, 0.0, 1.0);
            gl_Position = projectionMatrix * mvPos;
          }
        `,
        fragmentShader: /* glsl */ `
          precision highp float;
          uniform float uProgress;
          uniform float uTime;
          uniform vec3 uColor;
          uniform float uFluted;
          varying vec2 vUv;
          varying vec3 vViewNormal;
          varying vec3 vViewDir;
          varying float vCamDist;

          void main() {
            float camFade = smoothstep(0.65, 1.8, vCamDist);
            if (camFade <= 0.005) discard;

            vec3 vn = length(vViewNormal) > 1e-5 ? normalize(vViewNormal) : vec3(0.0, 0.0, 1.0);
            vec3 vd = length(vViewDir) > 1e-5 ? normalize(vViewDir) : vec3(0.0, 0.0, 1.0);
            float rim = pow(max(1.0 - abs(dot(vn, vd)), 0.0001), 1.65);

            float flow = 0.5 + 0.5 * sin(vUv.y * 22.0 + uTime * 28.0);
            float ribs = mix(0.65, 0.45 + 0.55 * pow(max(0.5 + 0.5 * cos(vUv.x * 50.265), 0.0001), 2.5), uFluted);
            float lenFade = smoothstep(0.0, 0.14, vUv.y) * smoothstep(1.0, 0.80, vUv.y);
            float env = pow(max(1.0 - uProgress, 0.0001), 1.35);

            vec3 darkRim = mix(vec3(0.032, 0.028, 0.036), uColor * 0.28, 0.32);
            vec3 brightRidge = min(mix(uColor, vec3(0.95, 0.72, 0.42), 0.12) * (1.02 + flow * 0.32), vec3(1.48));
            vec3 col = mix(darkRim, brightRidge, clamp(rim * 0.82 + flow * 0.22, 0.0, 1.0));

            float alpha = clamp((0.20 + rim * 0.54) * ribs * lenFade * env * camFade * 0.68, 0.0, 0.62);
            if (alpha <= 0.008) discard;
            gl_FragColor = vec4(col, alpha);
          }
        `,
        transparent: true,
        depthWrite: false,
        blending: THREE.NormalBlending,
        side: THREE.DoubleSide,
      });

      const ringMat = new THREE.ShaderMaterial({
        uniforms: {
          uProgress: { value: 0 },
          uColor: { value: new THREE.Color(0xe8f6ff) },
        },
        vertexShader: /* glsl */ `
          varying vec2 vUv;
          void main() {
            vUv = uv;
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          }
        `,
        fragmentShader: /* glsl */ `
          precision highp float;
          uniform float uProgress;
          uniform vec3 uColor;
          varying vec2 vUv;
          void main() {
            float env = pow(max(1.0 - uProgress, 0.0001), 1.45);
            float band = 0.68 + 0.32 * sin(vUv.x * 37.699);
            vec3 col = min(mix(uColor, vec3(1.0, 0.76, 0.48), 0.14) * 1.24, vec3(1.46));
            float alpha = clamp(env * band * 0.56, 0.0, 0.56);
            if (alpha <= 0.008) discard;
            gl_FragColor = vec4(col * alpha, alpha);
          }
        `,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
      });

      const grp = new THREE.Group();
      grp.visible = false;

      const flutedMesh = new THREE.Mesh(this.flutedGeo, coneMat);
      flutedMesh.renderOrder = 14;
      flutedMesh.frustumCulled = false;

      const pistonMesh = new THREE.Mesh(this.pistonGeo, coneMat);
      pistonMesh.renderOrder = 14;
      pistonMesh.frustumCulled = false;

      const wedgeMesh = new THREE.Mesh(this.wedgeGeo, coneMat);
      wedgeMesh.renderOrder = 14;
      wedgeMesh.frustumCulled = false;

      const rings: THREE.Mesh[] = [];
      for (let r = 0; r < 3; r++) {
        const rm = new THREE.Mesh(this.ringGeo, ringMat);
        rm.renderOrder = 15;
        rm.frustumCulled = false;
        rings.push(rm);
        grp.add(rm);
      }

      grp.add(flutedMesh, pistonMesh, wedgeMesh);
      this.group.add(grp);

      this.slots.push({
        active: false,
        delay: 0,
        age: 0,
        duration: 0.28,
        mode: 'fluted',
        length: 3.0,
        radius: 1.0,
        expandRate: 0.35,
        group: grp,
        flutedMesh,
        pistonMesh,
        wedgeMesh,
        rings,
        coneMat,
        ringMat,
      });
    }
  }

  private createFlutedTunnelGeo(): THREE.BufferGeometry {
    // 敞口槽纹长矛锥：底部在 z=0，尖端朝 +Z (z=1.0)
    const geo = new THREE.CylinderGeometry(0.14, 1.0, 1.0, 24, 1, true);
    geo.rotateX(Math.PI * 0.5);
    geo.translate(0, 0, 0.5);
    const pos = geo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const y = pos.getY(i);
      const z = pos.getZ(i);
      const ang = Math.atan2(y, x);
      const flute = 1.0 + 0.16 * Math.cos(ang * 8.0);
      pos.setXYZ(i, x * flute, y * flute, z);
    }
    geo.computeVertexNormals();
    return geo;
  }

  private createPistonConeGeo(): THREE.BufferGeometry {
    // 工业厚重 8 棱平直着色活塞音爆锥：尖端朝 +Z
    const raw = new THREE.ConeGeometry(1.0, 1.0, 8, 1, true);
    raw.rotateX(Math.PI * 0.5);
    raw.translate(0, 0, 0.5);
    const geo = raw.toNonIndexed();
    raw.dispose();
    geo.computeVertexNormals();
    return geo;
  }

  private createBulldozerWedgeGeo(): THREE.BufferGeometry {
    // 雕塑化三肋斜切 V 型超音速破风气浪锋面（收窄后翼，拒绝平直大粉片穿胸）
    const verts: number[] = [];
    const uvs: number[] = [];
    const pushQuad = (
      ax: number, ay: number, az: number, au: number, av: number,
      bx: number, by: number, bz: number, bu: number, bv: number,
      cx: number, cy: number, cz: number, cu: number, cv: number,
      dx: number, dy: number, dz: number, du: number, dv: number,
    ): void => {
      verts.push(ax, ay, az, bx, by, bz, cx, cy, cz, ax, ay, az, cx, cy, cz, dx, dy, dz);
      uvs.push(au, av, bu, bv, cu, cv, au, av, cu, cv, du, dv);
    };

    const addChevronRib = (zLead: number, zTrail: number, halfW: number, halfH: number, thickZ: number): void => {
      const midW = halfW * 0.48;
      const midZ = THREE.MathUtils.lerp(zLead, zTrail, 0.42);
      // 右翼上下破风斜面 (两段弧折形成立体弓形锋脊)
      pushQuad(0, 0, zLead, 0.5, 1.0, midW, halfH * 0.58, midZ, 0.78, 0.52, midW, 0.04, midZ - thickZ * 0.9, 0.78, 0.14, 0, 0, zLead - thickZ, 0.5, 0.25);
      pushQuad(midW, halfH * 0.58, midZ, 0.78, 0.52, halfW, halfH * 0.22, zTrail, 1.0, 0.10, halfW, -halfH * 0.08, zTrail - thickZ * 0.5, 1.0, 0.0, midW, 0.04, midZ - thickZ * 0.9, 0.78, 0.14);
      pushQuad(0, 0, zLead, 0.5, 1.0, 0, 0, zLead - thickZ, 0.5, 0.25, midW, -halfH * 0.52, midZ - thickZ * 0.9, 0.78, 0.14, midW, -halfH * 0.42, midZ, 0.78, 0.52);
      pushQuad(midW, -halfH * 0.42, midZ, 0.78, 0.52, midW, -halfH * 0.52, midZ - thickZ * 0.9, 0.78, 0.14, halfW, -halfH * 0.18, zTrail - thickZ * 0.5, 1.0, 0.0, halfW, -halfH * 0.12, zTrail, 1.0, 0.10);
      // 左翼镜像上下破风斜面
      pushQuad(0, 0, zLead, 0.5, 1.0, 0, 0, zLead - thickZ, 0.5, 0.25, -midW, 0.04, midZ - thickZ * 0.9, 0.22, 0.14, -midW, halfH * 0.58, midZ, 0.22, 0.52);
      pushQuad(-midW, halfH * 0.58, midZ, 0.22, 0.52, -midW, 0.04, midZ - thickZ * 0.9, 0.22, 0.14, -halfW, -halfH * 0.08, zTrail - thickZ * 0.5, 0.0, 0.0, -halfW, halfH * 0.22, zTrail, 0.0, 0.10);
      pushQuad(0, 0, zLead, 0.5, 1.0, -midW, -halfH * 0.42, midZ, 0.22, 0.52, -midW, -halfH * 0.52, midZ - thickZ * 0.9, 0.22, 0.14, 0, 0, zLead - thickZ, 0.5, 0.25);
      pushQuad(-midW, -halfH * 0.42, midZ, 0.22, 0.52, -halfW, -halfH * 0.12, zTrail, 0.0, 0.10, -halfW, -halfH * 0.18, zTrail - thickZ * 0.5, 0.0, 0.0, -midW, -halfH * 0.52, midZ - thickZ * 0.9, 0.22, 0.14);
    };

    addChevronRib(1.00, 0.46, 0.68, 0.48, 0.16);
    addChevronRib(0.76, 0.28, 0.80, 0.38, 0.14);
    addChevronRib(0.52, 0.14, 0.60, 0.26, 0.12);

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geo.computeVertexNormals();
    return geo;
  }

  public spawn(params: {
    px: number;
    py: number;
    pz: number;
    quat: THREE.Quaternion;
    mode: ShockConeMode;
    length: number;
    radius: number;
    colorHex: number;
    duration?: number;
    expandRate?: number;
    showRings?: boolean;
    delay?: number;
  }): void {
    const s = this.slots[this.cursor];
    this.cursor = (this.cursor + 1) % this.slots.length;

    s.active = true;
    s.delay = params.delay ?? 0;
    s.age = 0;
    s.duration = Math.max(0.10, params.duration ?? 0.28);
    s.mode = params.mode;
    s.length = params.length;
    s.radius = params.radius;
    s.expandRate = params.expandRate ?? 0.36;

    s.group.position.set(params.px, params.py, params.pz);
    s.group.quaternion.copy(params.quat);
    s.group.visible = s.delay <= 0;

    s.flutedMesh.visible = params.mode === 'fluted';
    s.pistonMesh.visible = params.mode === 'piston';
    s.wedgeMesh.visible = params.mode === 'wedge';
    const ringsVisible = params.showRings !== false;
    for (let r = 0; r < 3; r++) {
      s.rings[r].visible = ringsVisible && (params.mode !== 'rings_only' || r < 2);
    }

    s.flutedMesh.scale.set(params.radius, params.radius, params.length);
    s.pistonMesh.scale.set(params.radius, params.radius, params.length);
    s.wedgeMesh.scale.set(params.radius, Math.max(0.45, params.radius * 0.62), params.length);

    s.coneMat.uniforms.uFluted.value = params.mode === 'fluted' ? 1.0 : 0.0;
    s.coneMat.uniforms.uProgress.value = 0;
    (s.coneMat.uniforms.uColor.value as THREE.Color).setHex(params.colorHex);
    s.ringMat.uniforms.uProgress.value = 0;
    (s.ringMat.uniforms.uColor.value as THREE.Color).setHex(params.colorHex);
  }

  public update(dt: number, elapsedTime: number): void {
    for (let i = 0; i < this.slots.length; i++) {
      const s = this.slots[i];
      if (!s.active) continue;
      if (s.delay > 0) {
        s.delay -= dt;
        if (s.delay <= 0) {
          s.delay = 0;
          s.group.visible = true;
        } else {
          continue;
        }
      }
      s.age += dt;
      if (s.age >= s.duration) {
        s.active = false;
        s.group.visible = false;
        continue;
      }
      const t = s.age / s.duration;
      const eased = 1 - Math.pow(Math.max(0, 1 - t), 2.5);
      const radMult = 1.0 + eased * s.expandRate;
      const lenMult = 0.85 + Math.min(1.0, t / 0.14) * 0.25 + t * 0.12;

      s.flutedMesh.scale.set(s.radius * radMult, s.radius * radMult, s.length * lenMult);
      s.pistonMesh.scale.set(s.radius * radMult, s.radius * radMult, s.length * lenMult);
      s.wedgeMesh.scale.set(s.radius * radMult, Math.max(0.42, s.radius * 0.58), s.length * lenMult);

      for (let r = 0; r < 3; r++) {
        const ring = s.rings[r];
        if (!ring.visible) continue;
        const frac = s.mode === 'rings_only' ? (r === 0 ? 0.25 : 0.72) : s.mode === 'wedge' ? 0.36 + r * 0.28 : 0.18 + r * 0.31;
        ring.position.z = s.length * (frac + eased * 0.18);
        const rr = s.radius * (s.mode === 'rings_only' ? 0.86 + r * 0.28 : s.mode === 'wedge' ? 0.78 - r * 0.18 : 1.04 - r * 0.26) * (0.76 + eased * 0.48);
        ring.scale.set(rr, rr, 1.0);
      }

      s.coneMat.uniforms.uProgress.value = t;
      s.coneMat.uniforms.uTime.value = elapsedTime;
      s.ringMat.uniforms.uProgress.value = t;
    }
  }

  public clear(): void {
    for (let i = 0; i < this.slots.length; i++) {
      this.slots[i].active = false;
      this.slots[i].delay = 0;
      this.slots[i].group.visible = false;
    }
  }

  public dispose(): void {
    this.flutedGeo.dispose();
    this.pistonGeo.dispose();
    this.wedgeGeo.dispose();
    this.ringGeo.dispose();
    for (let i = 0; i < this.slots.length; i++) {
      this.slots[i].coneMat.dispose();
      this.slots[i].ringMat.dispose();
    }
  }
}

// ----------------------------------------------------------------------------
// H3. BarrierGeoPool — 三态异构防御屏障池 (Hex穹顶扇区 / 堡垒防爆墙板 / 相位扫描幕)
// ----------------------------------------------------------------------------

type BarrierMode = 'hex_dome' | 'fortress_slab' | 'phase_veil';

interface BarrierSlot {
  active: boolean;
  age: number;
  duration: number;
  mode: BarrierMode;
  baseScale: number;
  group: THREE.Group;
  domeGroup: THREE.Group;
  slabGroup: THREE.Group;
  veilMesh: THREE.Mesh;
  domeMat: THREE.ShaderMaterial;
  domeWireMat: THREE.LineBasicMaterial;
  slabMat: THREE.ShaderMaterial;
  slabFrameMat: THREE.LineBasicMaterial;
  veilMat: THREE.ShaderMaterial;
}

class BarrierGeoPool {
  public readonly group = new THREE.Group();
  private readonly domeGeo: THREE.BufferGeometry;
  private readonly domeEdgesGeo: THREE.EdgesGeometry;
  private readonly slabGeo: THREE.BufferGeometry;
  private readonly slabEdgesGeo: THREE.EdgesGeometry;
  private readonly veilGeo: THREE.BufferGeometry;
  private readonly slots: BarrierSlot[] = [];
  private readonly whiteColor = new THREE.Color(0xffffff);
  private cursor = 0;

  constructor(capacity: number) {
    this.group.name = 'BarrierGeoPool';
    this.domeGeo = this.createFrontDomeSectorGeo();
    this.domeEdgesGeo = new THREE.EdgesGeometry(this.domeGeo, 1);
    this.slabGeo = this.createFortressSlabGeo();
    this.slabEdgesGeo = new THREE.EdgesGeometry(this.slabGeo, 18);
    this.veilGeo = this.createPhaseVeilGeo();

    for (let i = 0; i < capacity; i++) {
      const grp = new THREE.Group();
      grp.visible = false;

      // Mode 1: Valkyrie Hex Aegis Dome Sector
      const domeGroup = new THREE.Group();
      const domeMat = new THREE.ShaderMaterial({
        uniforms: {
          uProgress: { value: 0 },
          uColor: { value: new THREE.Color(0xb44cff) },
        },
        vertexShader: /* glsl */ `
          varying vec3 vLocalPos;
          varying vec3 vViewNormal;
          varying vec3 vViewDir;
          void main() {
            vLocalPos = position;
            vec3 vn = normalMatrix * normal;
            vViewNormal = length(vn) > 1e-5 ? normalize(vn) : vec3(0.0, 0.0, 1.0);
            vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
            vec3 vd = -mvPos.xyz;
            vViewDir = length(vd) > 1e-5 ? normalize(vd) : vec3(0.0, 0.0, 1.0);
            gl_Position = projectionMatrix * mvPos;
          }
        `,
        fragmentShader: /* glsl */ `
          precision highp float;
          uniform float uProgress;
          uniform vec3 uColor;
          varying vec3 vLocalPos;
          varying vec3 vViewNormal;
          varying vec3 vViewDir;

          float hexDist(vec2 p) {
            p = abs(p);
            float c = dot(p, normalize(vec2(1.0, 1.73205)));
            return max(c, p.x);
          }

          void main() {
            vec2 hp = vLocalPos.xy * 4.2;
            vec2 r = vec2(1.0, 1.73205);
            vec2 h = r * 0.5;
            vec2 a = mod(hp, r) - h;
            vec2 b = mod(hp - h, r) - h;
            vec2 gv = length(a) < length(b) ? a : b;
            float edge = smoothstep(0.36, 0.49, hexDist(gv));

            vec3 vn = length(vViewNormal) > 1e-5 ? normalize(vViewNormal) : vec3(0.0, 0.0, 1.0);
            vec3 vd = length(vViewDir) > 1e-5 ? normalize(vViewDir) : vec3(0.0, 0.0, 1.0);
            float fresnel = pow(max(1.0 - abs(dot(vn, vd)), 0.0001), 2.1);
            float rimCut = smoothstep(-0.08, 0.25, vLocalPos.z);
            float fade = pow(max(1.0 - uProgress, 0.0001), 1.35);

            float mask = (0.14 + edge * 0.72 + fresnel * 0.55) * rimCut * fade;
            if (mask <= 0.01) discard;
            vec3 col = min(mix(uColor, vec3(0.92, 0.96, 1.0), edge * 0.35 + fresnel * 0.25) * 1.04, vec3(1.08));
            float alpha = clamp(mask * 0.46, 0.0, 0.46);
            gl_FragColor = vec4(col * alpha, alpha);
          }
        `,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
      });
      const domeMesh = new THREE.Mesh(this.domeGeo, domeMat);
      domeMesh.renderOrder = 15;
      const domeWireMat = new THREE.LineBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0.50,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      });
      const domeWire = new THREE.LineSegments(this.domeEdgesGeo, domeWireMat);
      domeWire.renderOrder = 16;
      domeGroup.add(domeMesh, domeWire);

      // Mode 2: Titan Riveted Fortress Blast-Wall Slab (NO dome!)
      const slabGroup = new THREE.Group();
      const slabMat = new THREE.ShaderMaterial({
        uniforms: {
          uProgress: { value: 0 },
          uColor: { value: new THREE.Color(0xff3b30) },
        },
        vertexShader: /* glsl */ `
          varying vec3 vLocalPos;
          varying vec3 vViewNormal;
          varying vec3 vViewDir;
          void main() {
            vLocalPos = position;
            vec3 vn = normalMatrix * normal;
            vViewNormal = length(vn) > 1e-5 ? normalize(vn) : vec3(0.0, 0.0, 1.0);
            vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
            vec3 vd = -mvPos.xyz;
            vViewDir = length(vd) > 1e-5 ? normalize(vd) : vec3(0.0, 0.0, 1.0);
            gl_Position = projectionMatrix * mvPos;
          }
        `,
        fragmentShader: /* glsl */ `
          precision highp float;
          uniform float uProgress;
          uniform vec3 uColor;
          varying vec3 vLocalPos;
          varying vec3 vViewNormal;
          varying vec3 vViewDir;

          void main() {
            vec3 vn = length(vViewNormal) > 1e-5 ? normalize(vViewNormal) : vec3(0.0, 0.0, 1.0);
            float lit = clamp(dot(vn, normalize(vec3(0.42, 0.78, 0.55))) * 0.5 + 0.5, 0.0, 1.0);

            // 工业斜纹警示条 + 装甲撞击辐射裂纹
            float hazardBand = step(0.86, abs(vLocalPos.y) / 1.32) * step(0.0, sin((vLocalPos.x + vLocalPos.y) * 14.0));
            float r = length(vLocalPos.xy);
            float dp = (r - mix(0.2, 1.85, uProgress)) * 7.5;
            float pulse = exp(-(dp * dp));
            float edgeGlow = smoothstep(1.18, 1.48, max(abs(vLocalPos.x) * 0.96, abs(vLocalPos.y) * 1.12));

            vec3 steel = vec3(0.11, 0.12, 0.15) * (0.65 + 0.85 * lit);
            vec3 hazardCol = mix(steel, uColor * 0.95, hazardBand * 0.72);
            vec3 col = hazardCol + uColor * (pulse * 0.95 + edgeGlow * 0.75);
            col = min(col, vec3(1.62));

            float alpha = clamp(pow(max(1.0 - smoothstep(0.45, 1.0, uProgress), 0.0001), 1.35) * 0.88, 0.0, 0.88);
            if (alpha <= 0.01) discard;
            gl_FragColor = vec4(col, alpha);
          }
        `,
        transparent: true,
        depthWrite: false,
        blending: THREE.NormalBlending,
        side: THREE.DoubleSide,
      });
      const slabMesh = new THREE.Mesh(this.slabGeo, slabMat);
      slabMesh.renderOrder = 14;
      const slabFrameMat = new THREE.LineBasicMaterial({
        color: 0xff5a36,
        transparent: true,
        opacity: 0.72,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      });
      const slabWire = new THREE.LineSegments(this.slabEdgesGeo, slabFrameMat);
      slabWire.renderOrder = 15;
      slabGroup.add(slabMesh, slabWire);

      // Mode 3: Phantom Translucent Scanline Phase Veil (NO dome!)
      const veilMat = new THREE.ShaderMaterial({
        uniforms: {
          uProgress: { value: 0 },
          uTime: { value: 0 },
          uColor: { value: new THREE.Color(0x00e5ff) },
        },
        vertexShader: /* glsl */ `
          varying vec2 vUv;
          void main() {
            vUv = uv;
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          }
        `,
        fragmentShader: /* glsl */ `
          precision highp float;
          uniform float uProgress;
          uniform float uTime;
          uniform vec3 uColor;
          varying vec2 vUv;
          void main() {
            float scan = 0.45 + 0.55 * step(0.55, fract(vUv.y * 28.0 - uTime * 16.0));
            float cols = smoothstep(0.90, 0.99, abs(sin(vUv.x * 25.1327)));
            float edge = smoothstep(0.0, 0.14, vUv.x) * smoothstep(1.0, 0.86, vUv.x) *
                         smoothstep(0.0, 0.12, vUv.y) * smoothstep(1.0, 0.88, vUv.y);
            float border = smoothstep(0.42, 0.49, abs(vUv.x - 0.5)) + smoothstep(0.44, 0.49, abs(vUv.y - 0.5));
            float fade = pow(max(1.0 - uProgress, 0.0001), 1.4);
            float mask = clamp((0.20 * scan + cols * 0.55 + border * 0.85) * edge * fade, 0.0, 1.0);
            if (mask <= 0.01) discard;
            vec3 col = min(mix(uColor, vec3(0.88, 0.98, 1.0), cols * 0.4 + border * 0.35) * 1.42, vec3(1.58));
            float alpha = clamp(mask * 0.62, 0.0, 0.62);
            gl_FragColor = vec4(col * alpha, alpha);
          }
        `,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
      });
      const veilMesh = new THREE.Mesh(this.veilGeo, veilMat);
      veilMesh.renderOrder = 15;

      grp.add(domeGroup, slabGroup, veilMesh);
      this.group.add(grp);

      this.slots.push({
        active: false,
        age: 0,
        duration: 0.36,
        mode: 'hex_dome',
        baseScale: 1.0,
        group: grp,
        domeGroup,
        slabGroup,
        veilMesh,
        domeMat,
        domeWireMat,
        slabMat,
        slabFrameMat,
        veilMat,
      });
    }
  }

  private createFrontDomeSectorGeo(): THREE.BufferGeometry {
    const raw = new THREE.IcosahedronGeometry(1.0, 1);
    const non = raw.toNonIndexed();
    raw.dispose();
    const pos = non.attributes.position as THREE.BufferAttribute;
    const kept: number[] = [];
    for (let i = 0; i < pos.count; i += 3) {
      const cz = (pos.getZ(i) + pos.getZ(i + 1) + pos.getZ(i + 2)) / 3;
      if (cz >= -0.05) {
        for (let k = 0; k < 3; k++) {
          kept.push(pos.getX(i + k), pos.getY(i + k), pos.getZ(i + k));
        }
      }
    }
    non.dispose();
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(kept, 3));
    geo.computeVertexNormals();
    return geo;
  }

  private createFortressSlabGeo(): THREE.BufferGeometry {
    const shape = new THREE.Shape();
    shape.moveTo(-1.12, -1.28);
    shape.lineTo(1.12, -1.28);
    shape.lineTo(1.52, -0.82);
    shape.lineTo(1.52, 0.82);
    shape.lineTo(1.12, 1.28);
    shape.lineTo(-1.12, 1.28);
    shape.lineTo(-1.52, 0.82);
    shape.lineTo(-1.52, -0.82);
    shape.closePath();

    const slab = new THREE.ExtrudeGeometry(shape, {
      depth: 0.20,
      bevelEnabled: true,
      bevelThickness: 0.05,
      bevelSize: 0.05,
      bevelSegments: 1,
    });
    slab.center();

    const parts: THREE.BufferGeometry[] = [slab];
    // 2 条纵置加劲肋 + 6 颗外露六角铆钉凸座
    for (const rx of [-0.72, 0.72]) {
      const rib = new THREE.BoxGeometry(0.18, 2.24, 0.34);
      rib.translate(rx, 0, 0.04);
      parts.push(rib);
    }
    const rivetCoords: Array<[number, number]> = [
      [-1.08, 0.78], [1.08, 0.78],
      [-1.22, 0.0], [1.22, 0.0],
      [-1.08, -0.78], [1.08, -0.78],
    ];
    for (let i = 0; i < rivetCoords.length; i++) {
      const nut = new THREE.CylinderGeometry(0.10, 0.11, 0.14, 6);
      nut.rotateX(Math.PI * 0.5);
      nut.translate(rivetCoords[i][0], rivetCoords[i][1], 0.18);
      parts.push(nut);
    }
    return mergeSimpleGeometries(parts);
  }

  private createPhaseVeilGeo(): THREE.BufferGeometry {
    const geo = new THREE.PlaneGeometry(2.6, 3.6, 16, 1);
    const pos = geo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      pos.setZ(i, -0.22 * (x * x));
    }
    geo.computeVertexNormals();
    return geo;
  }

  public spawn(params: {
    px: number;
    py: number;
    pz: number;
    quat: THREE.Quaternion;
    mode: BarrierMode;
    scale: number;
    colorHex: number;
    duration?: number;
  }): void {
    const s = this.slots[this.cursor];
    this.cursor = (this.cursor + 1) % this.slots.length;

    s.active = true;
    s.age = 0;
    s.duration = Math.max(0.12, params.duration ?? 0.36);
    s.mode = params.mode;
    s.baseScale = params.scale;

    s.group.visible = true;
    s.group.position.set(params.px, params.py, params.pz);
    s.group.quaternion.copy(params.quat);
    s.group.scale.setScalar(params.scale);

    s.domeGroup.visible = params.mode === 'hex_dome';
    s.slabGroup.visible = params.mode === 'fortress_slab';
    s.veilMesh.visible = params.mode === 'phase_veil';

    (s.domeMat.uniforms.uColor.value as THREE.Color).setHex(params.colorHex);
    s.domeMat.uniforms.uProgress.value = 0;
    s.domeWireMat.color.setHex(params.colorHex).lerp(this.whiteColor, 0.38);
    s.domeWireMat.opacity = 0.50;

    (s.slabMat.uniforms.uColor.value as THREE.Color).setHex(params.colorHex);
    s.slabMat.uniforms.uProgress.value = 0;
    s.slabFrameMat.color.setHex(params.colorHex);
    s.slabFrameMat.opacity = 0.72;

    (s.veilMat.uniforms.uColor.value as THREE.Color).setHex(params.colorHex);
    s.veilMat.uniforms.uProgress.value = 0;
  }

  public update(dt: number, elapsedTime: number): void {
    for (let i = 0; i < this.slots.length; i++) {
      const s = this.slots[i];
      if (!s.active) continue;
      s.age += dt;
      if (s.age >= s.duration) {
        s.active = false;
        s.group.visible = false;
        continue;
      }
      const t = s.age / s.duration;
      const pop = t < 0.14 ? 0.68 + (t / 0.14) * 0.36 : 1.04 + (t - 0.14) * 0.08;
      s.group.scale.setScalar(s.baseScale * pop);

      if (s.mode === 'hex_dome') {
        s.domeMat.uniforms.uProgress.value = t;
        s.domeWireMat.opacity = Math.pow(Math.max(0, 1 - t), 1.35) * 0.50;
      } else if (s.mode === 'fortress_slab') {
        s.slabMat.uniforms.uProgress.value = t;
        s.slabFrameMat.opacity = Math.pow(Math.max(0, 1 - t), 1.4) * 0.72;
      } else {
        s.veilMat.uniforms.uProgress.value = t;
        s.veilMat.uniforms.uTime.value = elapsedTime;
      }
    }
  }

  public clear(): void {
    for (let i = 0; i < this.slots.length; i++) {
      this.slots[i].active = false;
      this.slots[i].group.visible = false;
    }
  }

  public dispose(): void {
    this.domeGeo.dispose();
    this.domeEdgesGeo.dispose();
    this.slabGeo.dispose();
    this.slabEdgesGeo.dispose();
    this.veilGeo.dispose();
    for (let i = 0; i < this.slots.length; i++) {
      this.slots[i].domeMat.dispose();
      this.slots[i].domeWireMat.dispose();
      this.slots[i].slabMat.dispose();
      this.slots[i].slabFrameMat.dispose();
      this.slots[i].veilMat.dispose();
    }
  }
}

// ----------------------------------------------------------------------------
// H4. CraterSpikePool — 玄武岩/熔岩锯齿尖刺簇池 (64 实例, 实心暗岩+细红熔脉, 绝非白球)
// ----------------------------------------------------------------------------

interface CraterSpikeSlot {
  active: boolean;
  realTime: boolean;
  delay: number;
  age: number;
  duration: number;
  px: number;
  pz: number;
  radiusXZ: number;
  height: number;
  tiltAngle: number;
  yaw: number;
  r: number;
  g: number;
  b: number;
  seed: number;
}

class CraterSpikePool {
  public readonly mesh: THREE.InstancedMesh;
  private readonly slots: CraterSpikeSlot[] = [];
  private readonly magmaColorArray: Float32Array;
  private readonly heatArray: Float32Array;
  private readonly seedArray: Float32Array;
  private readonly magmaColorAttr: THREE.InstancedBufferAttribute;
  private readonly heatAttr: THREE.InstancedBufferAttribute;
  private readonly seedAttr: THREE.InstancedBufferAttribute;
  private cursor = 0;

  private readonly tmpPos = new THREE.Vector3();
  private readonly tmpQuat = new THREE.Quaternion();
  private readonly tmpTiltQuat = new THREE.Quaternion();
  private readonly tmpScale = new THREE.Vector3();
  private readonly tmpMat = new THREE.Matrix4();
  private readonly upAxis = new THREE.Vector3(0, 1, 0);
  private readonly xAxis = new THREE.Vector3(1, 0, 0);

  constructor(capacity: number, renderOrder: number) {
    const geo = this.createBasaltSpireGeo();

    this.magmaColorArray = new Float32Array(capacity * 3);
    this.heatArray = new Float32Array(capacity);
    this.seedArray = new Float32Array(capacity);
    this.magmaColorAttr = new THREE.InstancedBufferAttribute(this.magmaColorArray, 3);
    this.heatAttr = new THREE.InstancedBufferAttribute(this.heatArray, 1);
    this.seedAttr = new THREE.InstancedBufferAttribute(this.seedArray, 1);

    geo.setAttribute('aMagmaColor', this.magmaColorAttr);
    geo.setAttribute('aHeat', this.heatAttr);
    geo.setAttribute('aSeed', this.seedAttr);

    const mat = new THREE.ShaderMaterial({
      vertexShader: /* glsl */ `
        attribute vec3 aMagmaColor;
        attribute float aHeat;
        attribute float aSeed;
        varying vec3 vLocalPos;
        varying vec3 vWorldNormal;
        varying vec3 vViewDir;
        varying vec3 vMagmaColor;
        varying float vHeat;
        varying float vSeed;

        void main() {
          vLocalPos = position;
          vMagmaColor = aMagmaColor;
          vHeat = aHeat;
          vSeed = aSeed;

          vec4 worldPos = instanceMatrix * vec4(position, 1.0);
          // Correct for non-uniform growth. Inactive instances have zero scale.
          mat3 basis = mat3(instanceMatrix);
          vec3 scaleSq = vec3(dot(basis[0], basis[0]), dot(basis[1], basis[1]), dot(basis[2], basis[2]));
          vec3 wn = basis * (normal / max(scaleSq, vec3(1e-6)));
          vWorldNormal = length(wn) > 1e-5 ? normalize(wn) : vec3(0.0, 1.0, 0.0);
          vec4 mvPos = modelViewMatrix * worldPos;
          vec3 vd = cameraPosition - worldPos.xyz;
          vViewDir = length(vd) > 1e-5 ? normalize(vd) : vec3(0.0, 0.0, 1.0);
          gl_Position = projectionMatrix * mvPos;
        }
      `,
      fragmentShader: /* glsl */ `
        precision highp float;
        varying vec3 vLocalPos;
        varying vec3 vWorldNormal;
        varying vec3 vViewDir;
        varying vec3 vMagmaColor;
        varying float vHeat;
        varying float vSeed;

        float hash31(vec3 p) {
          p = fract(p * 0.3183099 + 0.1);
          p *= 17.0;
          return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
        }

        float noise3(vec3 x) {
          vec3 i = floor(x);
          vec3 f = fract(x);
          f = f * f * (3.0 - 2.0 * f);
          return mix(
            mix(
              mix(hash31(i + vec3(0.0, 0.0, 0.0)), hash31(i + vec3(1.0, 0.0, 0.0)), f.x),
              mix(hash31(i + vec3(0.0, 1.0, 0.0)), hash31(i + vec3(1.0, 1.0, 0.0)), f.x),
              f.y
            ),
            mix(
              mix(hash31(i + vec3(0.0, 0.0, 1.0)), hash31(i + vec3(1.0, 0.0, 1.0)), f.x),
              mix(hash31(i + vec3(0.0, 1.0, 1.0)), hash31(i + vec3(1.0, 1.0, 1.0)), f.x),
              f.y
            ),
            f.z
          );
        }

        float fbm3(vec3 p) {
          return noise3(p) * 0.62 + noise3(p * 2.13 + 3.7) * 0.28 + noise3(p * 4.37 - 1.9) * 0.10;
        }

        void main() {
          vec3 N = length(vWorldNormal) > 1e-5 ? normalize(vWorldNormal) : vec3(0.0, 1.0, 0.0);
          float keyLit = max(dot(N, normalize(vec3(0.46, 0.80, 0.36))), 0.0);
          float rimLit = pow(1.0 - clamp(dot(N, normalize(vViewDir)), 0.0, 1.0), 3.0);
          float isCold = smoothstep(0.05, 0.25, vMagmaColor.b - vMagmaColor.r);
          vec3 warmRock = mix(vec3(0.012, 0.009, 0.016), vec3(0.10, 0.082, 0.076), keyLit) + vec3(0.065, 0.087, 0.12) * rimLit;
          vec3 coldCrystal = mix(vec3(0.05, 0.16, 0.34), vec3(0.46, 0.78, 1.06), keyLit) + vec3(0.55, 0.86, 1.28) * rimLit;
          vec3 obsidian = mix(warmRock, coldCrystal, isCold);

          // 域扭曲 3D fBM 脊线发丝裂缝（暖色呈熔岩黑曜石，冷色呈极冻晶蓝冰柱！）
          vec3 np = vLocalPos * vec3(2.1, 3.5, 2.1) + vec3(vSeed * 3.1, -vSeed * 1.7, vSeed * 2.3);
          vec3 warp = vec3(fbm3(np), fbm3(np + 5.2), fbm3(np + 11.4)) - 0.5;
          float fn = fbm3(np * 1.45 + warp * 0.75);
          float ridge = 1.0 - abs(fn * 2.0 - 1.0);
          float thinVein = smoothstep(0.90, 0.985, ridge);
          float veinCore = smoothstep(0.952, 0.995, ridge);
          float rootFissure = exp(-((vLocalPos.y * 10.5) * (vLocalPos.y * 10.5))) * smoothstep(0.54, 0.86, ridge) * 0.65;

          vec3 deepCrimson = mix(vec3(0.74, 0.032, 0.008), vMagmaColor * 0.72, 0.28);
          vec3 fieryAmber = vec3(1.42, 0.34, 0.016);
          vec3 warmCol = mix(deepCrimson, fieryAmber, veinCore);
          vec3 coldCol = mix(vMagmaColor * 1.15, vec3(0.95, 0.99, 1.48), veinCore);
          vec3 magmaCol = mix(warmCol, coldCol, isCold);

          vec3 col = obsidian + magmaCol * (thinVein * 0.98 + rootFissure + 0.28 * exp(-4.0 * max(vLocalPos.y, 0.0))) * vHeat;
          col = min(col, vec3(1.52));
          gl_FragColor = vec4(col, 1.0);
        }
      `,
      transparent: false,
      depthWrite: true,
    });

    this.mesh = new THREE.InstancedMesh(geo, mat, capacity);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = renderOrder;

    this.tmpMat.makeScale(0, 0, 0);
    for (let i = 0; i < capacity; i++) {
      this.mesh.setMatrixAt(i, this.tmpMat);
      this.slots.push({
        active: false,
        realTime: false,
        delay: 0,
        age: 0,
        duration: 0.95,
        px: 0,
        pz: 0,
        radiusXZ: 0.6,
        height: 2.5,
        tiltAngle: 0.5,
        yaw: 0,
        r: 1.0,
        g: 0.23,
        b: 0.18,
        seed: i * 1.37,
      });
    }
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  private createBasaltSpireGeo(): THREE.BufferGeometry {
    // Closed fractured columns. Transform cap and side vertices identically.
    const column = (radius: number, height: number, seed: number) => {
      const rock = new THREE.CylinderGeometry(radius * 0.59, radius, height, 8, 4);
      rock.translate(0, height * 0.5, 0);
      const pos = rock.attributes.position;
      for (let i = 0; i < pos.count; i++) {
        const x = pos.getX(i);
        const z = pos.getZ(i);
        const y = pos.getY(i) / height;
        const a = Math.atan2(z, x);
        const fracture = 1 + 0.14 * Math.sin(3 * a + seed) + 0.09 * Math.cos(y * 15 + a * 2);
        const bevel = y * y * (x * 0.25 + z * 0.18) / radius;
        pos.setXYZ(i, x * fracture + y * radius * 0.19,
          height * (y * 0.91 + bevel), z * fracture + radius * 0.09 * Math.sin(y * 5));
      }
      return rock;
    };
    const core = column(0.60, 1, 0);
    const left = column(0.33, 0.57, 1.8).rotateZ(-0.31).translate(0.38, -0.05, 0.12);
    const right = column(0.30, 0.42, 4.2).rotateX(-0.34).translate(-0.29, -0.03, -0.30);
    const cluster = mergeSimpleGeometries([core, left, right]);
    cluster.computeVertexNormals();
    return cluster;
  }

  public spawn(params: {
    px: number;
    pz: number;
    radiusXZ: number;
    height: number;
    tiltAngle: number;
    yaw: number;
    colorHex: number;
    duration?: number;
    delay?: number;
    realTime?: boolean;
  }): void {
    const s = this.slots[this.cursor];
    this.cursor = (this.cursor + 1) % this.slots.length;

    const c = Math.max(0, Math.min(0xffffff, params.colorHex));
    s.active = true;
    s.realTime = params.realTime ?? false;
    s.delay = params.delay ?? 0;
    s.age = 0;
    s.duration = Math.max(0.35, params.duration ?? 1.0);
    s.px = params.px;
    s.pz = params.pz;
    s.radiusXZ = params.radiusXZ;
    s.height = params.height;
    s.tiltAngle = params.tiltAngle;
    s.yaw = params.yaw;
    s.r = ((c >> 16) & 255) / 255;
    s.g = ((c >> 8) & 255) / 255;
    s.b = (c & 255) / 255;
    s.seed = Math.random() * 15.0;
  }

  public update(dt: number, realDt = dt): void {
    let anyDirty = false;
    for (let i = 0; i < this.slots.length; i++) {
      const s = this.slots[i];
      if (!s.active) continue;
      anyDirty = true;
      const stepDt = s.realTime ? realDt : dt;

      if (s.delay > 0) {
        s.delay -= stepDt;
        this.tmpMat.makeScale(0, 0, 0);
        this.mesh.setMatrixAt(i, this.tmpMat);
        continue;
      }

      s.age += stepDt;
      if (s.age >= s.duration) {
        s.active = false;
        s.realTime = false;
        this.heatArray[i] = 0;
        this.tmpMat.makeScale(0, 0, 0);
        this.mesh.setMatrixAt(i, this.tmpMat);
        continue;
      }

      const t = s.age / s.duration;
      let yOffset: number;
      let scaleY: number;
      let heat: number;

      if (t < 0.14) {
        const k = t / 0.14;
        const erupt = 1.0 - Math.pow(Math.max(0, 1.0 - k), 3.0);
        yOffset = THREE.MathUtils.lerp(-s.height * 0.85, -0.06, erupt);
        scaleY = s.height * (0.92 + Math.sin(k * Math.PI) * 0.14);
        heat = 1.0;
      } else if (t < 0.62) {
        const k = (t - 0.14) / 0.48;
        yOffset = -0.06;
        scaleY = s.height * (1.0 - k * 0.04);
        heat = THREE.MathUtils.lerp(1.0, 0.56, k);
      } else {
        const k = (t - 0.62) / 0.38;
        yOffset = -0.06 - k * k * s.height * 1.18;
        scaleY = s.height * (0.96 - k * 0.18);
        heat = THREE.MathUtils.lerp(0.56, 0.06, k);
      }

      this.tmpPos.set(s.px, yOffset, s.pz);
      this.tmpQuat.setFromAxisAngle(this.upAxis, s.yaw);
      this.tmpTiltQuat.setFromAxisAngle(this.xAxis, s.tiltAngle);
      this.tmpQuat.multiply(this.tmpTiltQuat);
      this.tmpScale.set(s.radiusXZ, scaleY, s.radiusXZ);
      this.tmpMat.compose(this.tmpPos, this.tmpQuat, this.tmpScale);
      this.mesh.setMatrixAt(i, this.tmpMat);

      const ci = i * 3;
      this.magmaColorArray[ci] = s.r;
      this.magmaColorArray[ci + 1] = s.g;
      this.magmaColorArray[ci + 2] = s.b;
      this.heatArray[i] = heat;
      this.seedArray[i] = s.seed;
    }

    if (anyDirty) {
      this.mesh.instanceMatrix.needsUpdate = true;
      this.magmaColorAttr.needsUpdate = true;
      this.heatAttr.needsUpdate = true;
      this.seedAttr.needsUpdate = true;
    }
  }

  public clear(): void {
    this.tmpMat.makeScale(0, 0, 0);
    for (let i = 0; i < this.slots.length; i++) {
      this.slots[i].active = false;
      this.slots[i].realTime = false;
      this.slots[i].delay = 0;
      this.heatArray[i] = 0;
      this.mesh.setMatrixAt(i, this.tmpMat);
    }
    this.mesh.instanceMatrix.needsUpdate = true;
    this.heatAttr.needsUpdate = true;
  }

  public dispose(): void {
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
  }
}

// ----------------------------------------------------------------------------
// H5. DiamondAfterimagePool — 棱晶线框全息残影 + 交叉 X 刃架 (支持幻影五点绕行斩笼)
// ----------------------------------------------------------------------------

interface DiamondEchoSlot {
  active: boolean;
  realTime: boolean;
  delay: number;
  age: number;
  duration: number;
  orbiting: boolean;
  orbitCenterX: number;
  orbitCenterZ: number;
  orbitY: number;
  orbitRadius: number;
  orbitAngle: number;
  orbitSpeed: number;
  baseScale: number;
  group: THREE.Group;
  shellMat: THREE.ShaderMaterial;
  wireMat: THREE.LineBasicMaterial;
  crossMat: THREE.ShaderMaterial;
}

class DiamondAfterimagePool {
  public readonly group = new THREE.Group();
  private readonly prismGeo: THREE.BufferGeometry;
  private readonly prismEdgesGeo: THREE.EdgesGeometry;
  private readonly crossGeo: THREE.BufferGeometry;
  private readonly slots: DiamondEchoSlot[] = [];
  private cursor = 0;

  constructor(capacity: number) {
    this.group.name = 'DiamondAfterimagePool';
    // 流线型全息翼刃暗影剪影（窄身飞镖躯干 + 双掠翼尾刃，彻底告别八面体占位块与宽青胶带！）
    this.prismGeo = this.createWingedDaggerBodyGeo();
    this.prismEdgesGeo = new THREE.EdgesGeometry(this.prismGeo, 22);
    this.crossGeo = this.createThinBladeArcsGeo();

    for (let i = 0; i < capacity; i++) {
      const grp = new THREE.Group();
      grp.visible = false;

      const shellMat = new THREE.ShaderMaterial({
        uniforms: {
          uProgress: { value: 0 },
          uTime: { value: 0 },
          uColor: { value: new THREE.Color(0x00e5ff) },
        },
        vertexShader: /* glsl */ `
          varying vec3 vLocalPos;
          varying vec3 vViewNormal;
          varying vec3 vViewDir;
          void main() {
            vLocalPos = position;
            vec3 vn = normalMatrix * normal;
            vViewNormal = length(vn) > 1e-5 ? normalize(vn) : vec3(0.0, 0.0, 1.0);
            vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
            vec3 vd = -mvPos.xyz;
            vViewDir = length(vd) > 1e-5 ? normalize(vd) : vec3(0.0, 0.0, 1.0);
            gl_Position = projectionMatrix * mvPos;
          }
        `,
        fragmentShader: /* glsl */ `
          precision highp float;
          uniform float uProgress;
          uniform float uTime;
          uniform vec3 uColor;
          varying vec3 vLocalPos;
          varying vec3 vViewNormal;
          varying vec3 vViewDir;
          void main() {
            vec3 vn = length(vViewNormal) > 1e-5 ? normalize(vViewNormal) : vec3(0.0, 0.0, 1.0);
            vec3 vd = length(vViewDir) > 1e-5 ? normalize(vViewDir) : vec3(0.0, 0.0, 1.0);
            float fresnel = pow(max(1.0 - abs(dot(vn, vd)), 0.0001), 2.1);
            float scan = 0.25 + 0.75 * step(0.42, fract(vLocalPos.y * 13.0 - uTime * 14.0));
            float dissolve = smoothstep(uProgress * 1.18 - 0.14, uProgress * 1.18 + 0.16, clamp(vLocalPos.y / 3.25, 0.0, 1.0));
            float env = pow(max(1.0 - uProgress, 0.0001), 1.32);
            vec3 col = min(mix(uColor * 0.95, vec3(0.82, 0.97, 1.0), fresnel * 0.35) * 1.25, vec3(1.42));
            float alpha = clamp((0.12 + fresnel * 0.64) * scan * (0.28 + 0.72 * dissolve) * env * 0.40, 0.0, 0.40);
            if (alpha <= 0.008) discard;
            gl_FragColor = vec4(col * alpha, alpha);
          }
        `,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
      });
      const shell = new THREE.Mesh(this.prismGeo, shellMat);
      shell.renderOrder = 12;

      const wireMat = new THREE.LineBasicMaterial({
        color: 0x00e5ff,
        transparent: true,
        opacity: 0.62,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      });
      const wire = new THREE.LineSegments(this.prismEdgesGeo, wireMat);
      wire.renderOrder = 13;

      const crossMat = new THREE.ShaderMaterial({
        uniforms: {
          uProgress: { value: 0 },
          uColor: { value: new THREE.Color(0x00e5ff) },
        },
        vertexShader: /* glsl */ `
          varying vec3 vLocalPos;
          void main() {
            vLocalPos = position;
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          }
        `,
        fragmentShader: /* glsl */ `
          precision highp float;
          uniform float uProgress;
          uniform vec3 uColor;
          varying vec3 vLocalPos;
          void main() {
            float fade = pow(max(1.0 - uProgress, 0.0001), 1.38);
            float coreDark = 1.0 - smoothstep(0.18, 0.62, abs(vLocalPos.x) * 0.48);
            vec3 col = mix(uColor * 1.18, vec3(0.014, 0.024, 0.036), coreDark * 0.68);
            float alpha = clamp(fade * 0.58, 0.0, 0.58);
            if (alpha <= 0.01) discard;
            gl_FragColor = vec4(col, alpha);
          }
        `,
        transparent: true,
        depthWrite: false,
        blending: THREE.NormalBlending,
        side: THREE.DoubleSide,
      });
      const cross = new THREE.Mesh(this.crossGeo, crossMat);
      cross.renderOrder = 14;

      grp.add(shell, wire, cross);
      this.group.add(grp);

      this.slots.push({
        active: false,
        realTime: false,
        delay: 0,
        age: 0,
        duration: 0.34,
        orbiting: false,
        orbitCenterX: 0,
        orbitCenterZ: 0,
        orbitY: 0,
        orbitRadius: 3.5,
        orbitAngle: 0,
        orbitSpeed: 0,
        baseScale: 1.0,
        group: grp,
        shellMat,
        wireMat,
        crossMat,
      });
    }
  }

  private createWingedDaggerBodyGeo(): THREE.BufferGeometry {
    // 1. 窄身隐刃人形飞镖轮廓（尖锐护额顶峰 -> 窄胸肩甲 -> 疾风锥形收尾）
    const torsoShape = new THREE.Shape();
    torsoShape.moveTo(0, 0.24);
    torsoShape.lineTo(0.14, 0.88);
    torsoShape.lineTo(0.22, 1.56);
    torsoShape.lineTo(0.46, 2.24);
    torsoShape.lineTo(0.24, 2.52);
    torsoShape.lineTo(0.15, 2.74);
    torsoShape.lineTo(0.0, 3.08);
    torsoShape.lineTo(-0.15, 2.74);
    torsoShape.lineTo(-0.24, 2.52);
    torsoShape.lineTo(-0.46, 2.24);
    torsoShape.lineTo(-0.22, 1.56);
    torsoShape.lineTo(-0.14, 0.88);
    torsoShape.closePath();
    const torso = new THREE.ExtrudeGeometry(torsoShape, { depth: 0.14, bevelEnabled: true, bevelThickness: 0.05, bevelSize: 0.03, bevelSegments: 1 });
    torso.translate(0, 0, -0.07);

    // 2. 双对掠背飞翼刃（上主翼 + 下副翼）
    const makeWing = (side: 1 | -1, upper: boolean): THREE.BufferGeometry => {
      const s = new THREE.Shape();
      if (upper) {
        s.moveTo(side * 0.22, 2.02);
        s.lineTo(side * 1.18, 2.94);
        s.lineTo(side * 1.06, 2.60);
        s.lineTo(side * 0.44, 1.72);
      } else {
        s.moveTo(side * 0.20, 1.66);
        s.lineTo(side * 0.96, 2.18);
        s.lineTo(side * 0.82, 1.90);
        s.lineTo(side * 0.30, 1.38);
      }
      s.closePath();
      const g = new THREE.ExtrudeGeometry(s, { depth: 0.035, bevelEnabled: false });
      g.translate(0, 0, upper ? -0.14 : -0.19);
      g.rotateY(side * 0.28);
      return g;
    };

    return mergeSimpleGeometries([
      torso,
      makeWing(1, true),
      makeWing(-1, true),
      makeWing(1, false),
      makeWing(-1, false),
    ]);
  }

  private createThinBladeArcsGeo(): THREE.BufferGeometry {
    // 两条极细弯弧双刃轮廓 (最宽处仅 0.034m，彻底告别宽青胶带)
    const makeArcBlade = (side: 1 | -1): THREE.BufferGeometry => {
      const s = new THREE.Shape();
      s.moveTo(side * 0.16, 0.72);
      s.quadraticCurveTo(side * 0.82, 1.72, side * 0.52, 2.76);
      s.quadraticCurveTo(side * 0.74, 1.72, side * 0.19, 0.74);
      s.closePath();
      const g = new THREE.ExtrudeGeometry(s, { depth: 0.016, bevelEnabled: false, curveSegments: 10 });
      g.translate(0, 0, 0.08);
      g.rotateY(side * 0.18);
      return g;
    };
    return mergeSimpleGeometries([makeArcBlade(1), makeArcBlade(-1)]);
  }

  public spawn(params: {
    px: number;
    py: number;
    pz: number;
    yaw: number;
    colorHex: number;
    scale?: number;
    duration?: number;
    delay?: number;
    orbitCenterX?: number;
    orbitCenterZ?: number;
    orbitRadius?: number;
    orbitAngle?: number;
    orbitSpeed?: number;
    realTime?: boolean;
  }): void {
    const s = this.slots[this.cursor];
    this.cursor = (this.cursor + 1) % this.slots.length;

    s.active = true;
    s.realTime = params.realTime ?? false;
    s.delay = params.delay ?? 0;
    s.age = 0;
    s.duration = Math.max(0.12, params.duration ?? 0.36);
    s.baseScale = params.scale ?? 1.0;

    if (params.orbitRadius !== undefined && params.orbitCenterX !== undefined && params.orbitCenterZ !== undefined) {
      s.orbiting = true;
      s.orbitCenterX = params.orbitCenterX;
      s.orbitCenterZ = params.orbitCenterZ;
      s.orbitY = params.py;
      s.orbitRadius = params.orbitRadius;
      s.orbitAngle = params.orbitAngle ?? 0;
      s.orbitSpeed = params.orbitSpeed ?? 0;
      s.group.position.set(
        s.orbitCenterX + Math.sin(s.orbitAngle) * s.orbitRadius,
        s.orbitY,
        s.orbitCenterZ + Math.cos(s.orbitAngle) * s.orbitRadius,
      );
      s.group.rotation.set(0, s.orbitAngle + Math.PI, 0);
    } else {
      s.orbiting = false;
      s.group.position.set(params.px, params.py, params.pz);
      s.group.rotation.set(0, params.yaw, 0);
    }

    s.group.scale.setScalar(s.baseScale);
    s.group.visible = s.delay <= 0;
    (s.shellMat.uniforms.uColor.value as THREE.Color).setHex(params.colorHex);
    s.shellMat.uniforms.uProgress.value = 0;
    s.wireMat.color.setHex(params.colorHex);
    s.wireMat.opacity = 0.62;
    (s.crossMat.uniforms.uColor.value as THREE.Color).setHex(params.colorHex);
    s.crossMat.uniforms.uProgress.value = 0;
  }

  public update(
    dt: number,
    elapsedTime: number,
    realDt = dt,
    realElapsedTime = elapsedTime,
  ): void {
    for (let i = 0; i < this.slots.length; i++) {
      const s = this.slots[i];
      if (!s.active) continue;
      const stepDt = s.realTime ? realDt : dt;
      const timeVal = s.realTime ? realElapsedTime : elapsedTime;
      if (s.delay > 0) {
        s.delay -= stepDt;
        if (s.delay <= 0) {
          s.delay = 0;
          s.group.visible = true;
        } else {
          continue;
        }
      }
      s.age += stepDt;
      if (s.age >= s.duration) {
        s.active = false;
        s.realTime = false;
        s.group.visible = false;
        continue;
      }
      const t = s.age / s.duration;
      if (s.orbiting) {
        s.orbitAngle += s.orbitSpeed * stepDt;
        s.group.position.set(
          s.orbitCenterX + Math.sin(s.orbitAngle) * s.orbitRadius,
          s.orbitY,
          s.orbitCenterZ + Math.cos(s.orbitAngle) * s.orbitRadius,
        );
        s.group.rotation.set(0, s.orbitAngle + Math.PI, 0);
      }
      s.group.scale.set(
        s.baseScale * (1.0 - t * 0.14),
        s.baseScale * (1.0 + t * 0.08),
        s.baseScale * (1.0 - t * 0.14),
      );
      s.shellMat.uniforms.uProgress.value = t;
      s.shellMat.uniforms.uTime.value = timeVal;
      s.wireMat.opacity = Math.pow(Math.max(0, 1 - t), 1.35) * 0.62;
      s.crossMat.uniforms.uProgress.value = t;
    }
  }

  public clear(): void {
    for (let i = 0; i < this.slots.length; i++) {
      this.slots[i].active = false;
      this.slots[i].realTime = false;
      this.slots[i].delay = 0;
      this.slots[i].group.visible = false;
    }
  }

  public dispose(): void {
    this.prismGeo.dispose();
    this.prismEdgesGeo.dispose();
    this.crossGeo.dispose();
    for (let i = 0; i < this.slots.length; i++) {
      this.slots[i].shellMat.dispose();
      this.slots[i].wireMat.dispose();
      this.slots[i].crossMat.dispose();
    }
  }
}

// ----------------------------------------------------------------------------
// H6. RiftLinePool — 极细剃刀菱针断界裂线池 (纵横长宽比 28:1..48:1, 漆黑核+锐亮缝)
// ----------------------------------------------------------------------------

interface RiftLineSlot {
  active: boolean;
  realTime: boolean;
  delay: number;
  age: number;
  duration: number;
  length: number;
  aspect: number;
  glintSize: number;
  mesh: THREE.Mesh;
  mat: THREE.ShaderMaterial;
  glintMesh: THREE.Mesh;
  glintMat: THREE.ShaderMaterial;
}

class RiftLinePool {
  public readonly group = new THREE.Group();
  private readonly geometry: THREE.BufferGeometry;
  private readonly glintGeo: THREE.BufferGeometry;
  private readonly slots: RiftLineSlot[] = [];
  private cursor = 0;

  constructor(capacity: number) {
    this.group.name = 'RiftLinePool';
    this.geometry = this.createCrossedNeedleGeo();
    this.glintGeo = this.createCrossedGlintGeo();

    for (let i = 0; i < capacity; i++) {
      const mat = new THREE.ShaderMaterial({
        uniforms: {
          uProgress: { value: 0 },
          uSeed: { value: i * 2.31 + 0.4 },
          uColor: { value: new THREE.Color(0x00e5ff) },
        },
        vertexShader: /* glsl */ `
          varying vec2 vUv;
          varying float vCamDist;
          void main() {
            vUv = uv;
            vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
            vCamDist = length(mvPos.xyz);
            gl_Position = projectionMatrix * mvPos;
          }
        `,
        fragmentShader: /* glsl */ `
          precision highp float;
          uniform float uProgress;
          uniform float uSeed;
          uniform vec3 uColor;
          varying vec2 vUv;
          varying float vCamDist;

          float hash21(vec2 p) {
            p = fract(p * vec2(127.1, 311.7));
            p += dot(p, p + 34.23);
            return fract(p.x * p.y);
          }

          void main() {
            float camFade = smoothstep(0.55, 1.5, vCamDist);
            if (camFade <= 0.005) discard;

            float along = sin(clamp(vUv.x, 0.0, 1.0) * 3.14159265);
            float centerDist = abs(vUv.y - 0.5) * 2.0;

            float openEnv = smoothstep(0.0, 0.07, uProgress);
            float fadeEnv = pow(max(1.0 - smoothstep(0.46, 1.0, uProgress), 0.0001), 1.45);
            float dissolveT = smoothstep(0.32, 1.0, uProgress);

            float grain = hash21(vec2(vUv.x * 38.0 + uSeed, vUv.y * 8.0));
            float tipFade = smoothstep(0.0, 0.16, vUv.x) * smoothstep(1.0, 0.84, vUv.x);
            float dissolveMask = smoothstep(
              dissolveT * 1.15 - 0.25,
              dissolveT * 1.15 + 0.12,
              grain * 0.65 + (1.0 - centerDist) * 0.35 + along * 0.35
            );
            if (dissolveMask * tipFade <= 0.008) discard;

            // 漆黑虚空裂芯 + 双侧超窄高对比能量锋缝（两端严格收尖至 0，零平头双轨截断）
            float halfCore = 0.34 * pow(max(along, 0.0001), 0.95);
            float voidCore = (1.0 - smoothstep(halfCore * 0.78, halfCore * 1.08, centerDist)) * tipFade;
            float dRim = (centerDist - halfCore) * 9.0;
            float seam = exp(-(dRim * dRim)) * along * tipFade;
            float whiteTip = exp(-((centerDist - halfCore) * 20.0) * ((centerDist - halfCore) * 20.0)) * along * tipFade;

            vec3 voidBlack = vec3(0.008, 0.008, 0.015);
            vec3 brightSeam = uColor * seam * 1.55 + mix(uColor, vec3(1.0), 0.72) * whiteTip * 1.25;
            vec3 col = min(mix(brightSeam, voidBlack + whiteTip * 0.18, voidCore * 0.94), vec3(1.85));

            float alpha = clamp(max(voidCore * 0.94, seam * 0.92 + whiteTip * 0.8) * dissolveMask * openEnv * fadeEnv * camFade, 0.0, 0.94);
            if (alpha <= 0.008) discard;
            gl_FragColor = vec4(col, alpha);
          }
        `,
        transparent: true,
        depthWrite: false,
        blending: THREE.NormalBlending,
        side: THREE.DoubleSide,
      });

      const glintMat = new THREE.ShaderMaterial({
        uniforms: {
          uProgress: { value: 0 },
          uColor: { value: new THREE.Color(0xffe0a8) },
        },
        vertexShader: /* glsl */ `
          varying vec2 vUv;
          void main() {
            vUv = uv;
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          }
        `,
        fragmentShader: /* glsl */ `
          precision highp float;
          uniform float uProgress;
          uniform vec3 uColor;
          varying vec2 vUv;
          void main() {
            vec2 p = vUv * 2.0 - 1.0;
            float r = length(p);
            if (r > 1.0) discard;
            float rayH = exp(-abs(p.y) * 16.0 - abs(p.x) * 2.3);
            float rayV = exp(-abs(p.x) * 16.0 - abs(p.y) * 2.3);
            float core = exp(-(r * r) * 24.0);
            float pulse = (uProgress < 0.22 ? (uProgress / 0.22) : pow(max(1.0 - (uProgress - 0.22) / 0.78, 0.0001), 1.8));
            float mask = clamp((rayH * 0.95 + rayV * 0.85 + core * 1.15) * smoothstep(1.0, 0.65, r), 0.0, 1.0);
            if (mask <= 0.01) discard;
            vec3 steelWhite = vec3(1.0, 0.97, 0.90);
            vec3 col = min(mix(uColor, steelWhite, clamp(core * 0.88 + 0.32, 0.0, 1.0)) * 1.62, vec3(1.65));
            float alpha = clamp(mask * pulse * 0.70, 0.0, 0.70);
            gl_FragColor = vec4(col * alpha, alpha);
          }
        `,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
      });

      const mesh = new THREE.Mesh(this.geometry, mat);
      mesh.visible = false;
      mesh.frustumCulled = false;
      mesh.renderOrder = 17;

      const glintMesh = new THREE.Mesh(this.glintGeo, glintMat);
      glintMesh.visible = false;
      glintMesh.frustumCulled = false;
      glintMesh.renderOrder = 18;

      this.group.add(mesh, glintMesh);

      this.slots.push({
        active: false,
        realTime: false,
        delay: 0,
        age: 0,
        duration: 0.38,
        length: 4.0,
        aspect: 34,
        glintSize: 0,
        mesh,
        mat,
        glintMesh,
        glintMat,
      });
    }
  }

  private createCrossedGlintGeo(): THREE.BufferGeometry {
    // 双正交紧致四角钢锋闪星面片（任意视角可读）
    const p1 = new THREE.PlaneGeometry(1.0, 1.0);
    const p2 = new THREE.PlaneGeometry(1.0, 1.0);
    p2.rotateY(Math.PI * 0.5);
    const non1 = p1.toNonIndexed();
    const non2 = p2.toNonIndexed();
    p1.dispose();
    p2.dispose();
    const pos1 = non1.attributes.position as THREE.BufferAttribute;
    const pos2 = non2.attributes.position as THREE.BufferAttribute;
    const uv1 = non1.attributes.uv as THREE.BufferAttribute;
    const uv2 = non2.attributes.uv as THREE.BufferAttribute;
    const positions = new Float32Array((pos1.count + pos2.count) * 3);
    const uvs = new Float32Array((uv1.count + uv2.count) * 2);
    positions.set(pos1.array as Float32Array, 0);
    positions.set(pos2.array as Float32Array, pos1.count * 3);
    uvs.set(uv1.array as Float32Array, 0);
    uvs.set(uv2.array as Float32Array, uv1.count * 2);
    non1.dispose();
    non2.dispose();
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    return geo;
  }

  private createCrossedNeedleGeo(): THREE.BufferGeometry {
    // 双正交十字交叉菱针面片，保证 360° 环绕镜任意视角都不消失成一条零像素线
    const verts: number[] = [];
    const uvs: number[] = [];
    const addDiamond = (isXZ: boolean): void => {
      const p0 = isXZ ? [-0.5, 0, 0] : [-0.5, 0, 0];
      const p1 = isXZ ? [0, 0, 0.5] : [0, 0.5, 0];
      const p2 = isXZ ? [0.5, 0, 0] : [0.5, 0, 0];
      const p3 = isXZ ? [0, 0, -0.5] : [0, -0.5, 0];
      verts.push(...p0, ...p1, ...p2, ...p0, ...p2, ...p3);
      uvs.push(0, 0.5, 0.5, 1, 1, 0.5, 0, 0.5, 1, 0.5, 0.5, 0);
    };
    addDiamond(false);
    addDiamond(true);

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    return geo;
  }

  public spawn(params: {
    px: number;
    py: number;
    pz: number;
    quat: THREE.Quaternion;
    length: number;
    aspect?: number;
    colorHex: number;
    duration?: number;
    delay?: number;
    glintSize?: number;
    realTime?: boolean;
  }): void {
    const s = this.slots[this.cursor];
    this.cursor = (this.cursor + 1) % this.slots.length;

    s.active = true;
    s.realTime = params.realTime ?? false;
    s.delay = params.delay ?? 0;
    s.age = 0;
    s.duration = Math.max(0.10, params.duration ?? 0.36);
    s.length = params.length;
    s.aspect = Math.max(24, Math.min(52, params.aspect ?? 36));
    s.glintSize = Math.min(0.75, params.glintSize ?? 0);

    s.mesh.position.set(params.px, params.py, params.pz);
    s.mesh.quaternion.copy(params.quat);
    const w = s.length / s.aspect;
    s.mesh.scale.set(s.length * 0.25, w, w);
    s.mesh.visible = s.delay <= 0;

    (s.mat.uniforms.uColor.value as THREE.Color).setHex(params.colorHex);
    s.mat.uniforms.uProgress.value = 0;
    s.mat.uniforms.uSeed.value = Math.random() * 20.0;

    if (s.glintSize > 0.01) {
      s.glintMesh.position.set(params.px, params.py, params.pz);
      s.glintMesh.quaternion.copy(params.quat);
      s.glintMesh.scale.setScalar(s.glintSize);
      s.glintMesh.visible = s.delay <= 0;
      (s.glintMat.uniforms.uColor.value as THREE.Color).setHex(params.colorHex);
      s.glintMat.uniforms.uProgress.value = 0;
    } else {
      s.glintMesh.visible = false;
    }
  }

  public update(dt: number, realDt = dt): void {
    for (let i = 0; i < this.slots.length; i++) {
      const s = this.slots[i];
      if (!s.active) continue;
      const stepDt = s.realTime ? realDt : dt;
      if (s.delay > 0) {
        s.delay -= stepDt;
        if (s.delay <= 0) {
          s.delay = 0;
          s.mesh.visible = true;
          if (s.glintSize > 0.01) s.glintMesh.visible = true;
        } else {
          continue;
        }
      }
      s.age += stepDt;
      if (s.age >= s.duration) {
        s.active = false;
        s.realTime = false;
        s.mesh.visible = false;
        s.glintMesh.visible = false;
        continue;
      }
      const t = s.age / s.duration;
      const snap = Math.min(1.0, t / 0.08);
      const lenScale = s.length * (0.28 + 0.72 * snap + t * 0.08);
      const baseW = (s.length / s.aspect) * (1.28 - t * 0.62);
      s.mesh.scale.set(lenScale, Math.max(0.03, baseW), Math.max(0.03, baseW));
      s.mat.uniforms.uProgress.value = t;
      if (s.glintSize > 0.01) {
        const gs = s.glintSize * (0.65 + 0.55 * Math.sin(Math.min(1.0, t * 2.5) * Math.PI * 0.5));
        s.glintMesh.scale.setScalar(gs);
        s.glintMat.uniforms.uProgress.value = t;
      }
    }
  }

  public clear(): void {
    for (let i = 0; i < this.slots.length; i++) {
      this.slots[i].active = false;
      this.slots[i].realTime = false;
      this.slots[i].delay = 0;
      this.slots[i].mesh.visible = false;
      this.slots[i].glintMesh.visible = false;
    }
  }

  public dispose(): void {
    this.geometry.dispose();
    this.glintGeo.dispose();
    for (let i = 0; i < this.slots.length; i++) {
      this.slots[i].mat.dispose();
      this.slots[i].glintMat.dispose();
    }
  }
}

// ----------------------------------------------------------------------------
// H7. LightningBoltPool — 折线中点偏移电弧闪电池 (6-10段, <=2分叉, 45-90ms频闪, 零GC)
// ----------------------------------------------------------------------------

const BOLT_TRUNK_SEGS = 10;
const BOLT_FORK_SEGS = 4;
const BOLT_MAX_FORKS = 2;

interface LightningBoltSlot {
  active: boolean;
  realTime: boolean;
  delay: number;
  age: number;
  duration: number;
  strobeTimer: number;
  strobePeriod: number;
  strobeLevel: number;
  segments: number;
  forkCount: number;
  baseWidth: number;
  jitterAmp: number;
  sx: number;
  sy: number;
  sz: number;
  ex: number;
  ey: number;
  ez: number;
  mesh: THREE.Mesh;
  geo: THREE.BufferGeometry;
  posAttr: THREE.BufferAttribute;
  positions: Float32Array;
  mat: THREE.ShaderMaterial;
  trunkX: Float32Array;
  trunkY: Float32Array;
  trunkZ: Float32Array;
  forkX: Float32Array;
  forkY: Float32Array;
  forkZ: Float32Array;
}

class LightningBoltPool {
  public readonly group = new THREE.Group();
  private readonly slots: LightningBoltSlot[] = [];
  private cursor = 0;

  private readonly tmpDir = new THREE.Vector3();
  private readonly tmpRight = new THREE.Vector3();
  private readonly tmpUp = new THREE.Vector3();
  private readonly worldUp = new THREE.Vector3(0, 1, 0);
  private readonly worldX = new THREE.Vector3(1, 0, 0);

  constructor(capacity: number) {
    this.group.name = 'LightningBoltPool';
    const totalStrips = (BOLT_TRUNK_SEGS + BOLT_MAX_FORKS * BOLT_FORK_SEGS) * 2;
    const totalVerts = totalStrips * 4;
    const totalIndices = totalStrips * 6;

    for (let i = 0; i < capacity; i++) {
      const positions = new Float32Array(totalVerts * 3);
      const uvs = new Float32Array(totalVerts * 2);
      const indices = new Uint16Array(totalIndices);

      for (let s = 0; s < totalStrips; s++) {
        const vb = s * 4;
        uvs[vb * 2] = 0;
        uvs[vb * 2 + 1] = 0;
        uvs[(vb + 1) * 2] = 0;
        uvs[(vb + 1) * 2 + 1] = 1;
        uvs[(vb + 2) * 2] = 1;
        uvs[(vb + 2) * 2 + 1] = 0;
        uvs[(vb + 3) * 2] = 1;
        uvs[(vb + 3) * 2 + 1] = 1;
        const ib = s * 6;
        indices[ib] = vb;
        indices[ib + 1] = vb + 1;
        indices[ib + 2] = vb + 2;
        indices[ib + 3] = vb + 1;
        indices[ib + 4] = vb + 3;
        indices[ib + 5] = vb + 2;
      }

      const geo = new THREE.BufferGeometry();
      const posAttr = new THREE.BufferAttribute(positions, 3);
      posAttr.setUsage(THREE.DynamicDrawUsage);
      geo.setAttribute('position', posAttr);
      geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
      geo.setIndex(new THREE.BufferAttribute(indices, 1));

      const mat = new THREE.ShaderMaterial({
        uniforms: {
          uAlpha: { value: 1.0 },
          uColor: { value: new THREE.Color(0xc864ff) },
        },
        vertexShader: /* glsl */ `
          varying vec2 vUv;
          void main() {
            vUv = uv;
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          }
        `,
        fragmentShader: /* glsl */ `
          precision highp float;
          uniform float uAlpha;
          uniform vec3 uColor;
          varying vec2 vUv;
          void main() {
            float d = abs(vUv.y - 0.5) * 2.0;
            float core = exp(-((d * 3.8) * (d * 3.8)));
            float halo = exp(-((d * 1.9) * (d * 1.9))) * 0.65;
            vec3 col = uColor * halo * 1.45 + mix(uColor, vec3(1.0, 0.98, 1.0), 0.78) * core * 1.65;
            col = min(col, vec3(1.72));
            float alpha = clamp((core + halo * 0.55) * uAlpha * 0.68, 0.0, 0.68);
            if (alpha <= 0.01) discard;
            gl_FragColor = vec4(col * alpha, alpha);
          }
        `,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
      });

      const mesh = new THREE.Mesh(geo, mat);
      mesh.visible = false;
      mesh.frustumCulled = false;
      mesh.renderOrder = 17;
      this.group.add(mesh);

      this.slots.push({
        active: false,
        realTime: false,
        delay: 0,
        age: 0,
        duration: 0.24,
        strobeTimer: 0,
        strobePeriod: 0.06,
        strobeLevel: 1.0,
        segments: 8,
        forkCount: 1,
        baseWidth: 0.14,
        jitterAmp: 0.35,
        sx: 0, sy: 0, sz: 0,
        ex: 0, ey: 1, ez: 0,
        mesh,
        geo,
        posAttr,
        positions,
        mat,
        trunkX: new Float32Array(BOLT_TRUNK_SEGS + 1),
        trunkY: new Float32Array(BOLT_TRUNK_SEGS + 1),
        trunkZ: new Float32Array(BOLT_TRUNK_SEGS + 1),
        forkX: new Float32Array(BOLT_FORK_SEGS + 1),
        forkY: new Float32Array(BOLT_FORK_SEGS + 1),
        forkZ: new Float32Array(BOLT_FORK_SEGS + 1),
      });
    }
  }

  private writeSegmentCross(
    positions: Float32Array,
    stripIdx: number,
    ax: number, ay: number, az: number,
    bx: number, by: number, bz: number,
    rx: number, ry: number, rz: number,
    ux: number, uy: number, uz: number,
    hw: number,
  ): void {
    // Strip A (offset along Right)
    let vb = stripIdx * 12;
    positions[vb] = ax - rx * hw; positions[vb + 1] = ay - ry * hw; positions[vb + 2] = az - rz * hw;
    positions[vb + 3] = ax + rx * hw; positions[vb + 4] = ay + ry * hw; positions[vb + 5] = az + rz * hw;
    positions[vb + 6] = bx - rx * hw; positions[vb + 7] = by - ry * hw; positions[vb + 8] = bz - rz * hw;
    positions[vb + 9] = bx + rx * hw; positions[vb + 10] = by + ry * hw; positions[vb + 11] = bz + rz * hw;
    // Strip B (offset along Up)
    vb += 12;
    positions[vb] = ax - ux * hw; positions[vb + 1] = ay - uy * hw; positions[vb + 2] = az - uz * hw;
    positions[vb + 3] = ax + ux * hw; positions[vb + 4] = ay + uy * hw; positions[vb + 5] = az + uz * hw;
    positions[vb + 6] = bx - ux * hw; positions[vb + 7] = by - uy * hw; positions[vb + 8] = bz - uz * hw;
    positions[vb + 9] = bx + ux * hw; positions[vb + 10] = by + uy * hw; positions[vb + 11] = bz + uz * hw;
  }

  private regenerateGeometry(s: LightningBoltSlot): void {
    this.tmpDir.set(s.ex - s.sx, s.ey - s.sy, s.ez - s.sz);
    const len = this.tmpDir.length();
    if (len < 1e-4) {
      this.tmpDir.set(0, 1, 0);
    } else {
      this.tmpDir.multiplyScalar(1 / len);
    }
    this.tmpRight.crossVectors(this.tmpDir, this.worldUp);
    if (this.tmpRight.lengthSq() < 1e-4) {
      this.tmpRight.crossVectors(this.tmpDir, this.worldX);
    }
    this.tmpRight.normalize();
    this.tmpUp.crossVectors(this.tmpRight, this.tmpDir).normalize();

    const rx = this.tmpRight.x;
    const ry = this.tmpRight.y;
    const rz = this.tmpRight.z;
    const ux = this.tmpUp.x;
    const uy = this.tmpUp.y;
    const uz = this.tmpUp.z;

    const segs = s.segments;
    for (let i = 0; i <= segs; i++) {
      const f = i / segs;
      const env = Math.sin(f * Math.PI);
      const jR = i === 0 || i === segs ? 0 : (Math.random() - 0.5) * 2.0 * s.jitterAmp * env;
      const jU = i === 0 || i === segs ? 0 : (Math.random() - 0.5) * 2.0 * s.jitterAmp * env;
      s.trunkX[i] = s.sx + (s.ex - s.sx) * f + rx * jR + ux * jU;
      s.trunkY[i] = s.sy + (s.ey - s.sy) * f + ry * jR + uy * jU;
      s.trunkZ[i] = s.sz + (s.ez - s.sz) * f + rz * jR + uz * jU;
    }

    s.positions.fill(0);
    let stripIdx = 0;
    for (let i = 0; i < segs; i++) {
      const hw = s.baseWidth * (1.0 - (i / segs) * 0.42);
      this.writeSegmentCross(
        s.positions, stripIdx,
        s.trunkX[i], s.trunkY[i], s.trunkZ[i],
        s.trunkX[i + 1], s.trunkY[i + 1], s.trunkZ[i + 1],
        rx, ry, rz, ux, uy, uz, hw,
      );
      stripIdx += 2;
    }

    // 跳过未用主干槽位以保持索引一致
    stripIdx = BOLT_TRUNK_SEGS * 2;
    for (let fk = 0; fk < s.forkCount; fk++) {
      const branchIdx = Math.min(segs - 2, Math.max(1, Math.floor(segs * (fk === 0 ? 0.36 : 0.64))));
      const bx0 = s.trunkX[branchIdx];
      const by0 = s.trunkY[branchIdx];
      const bz0 = s.trunkZ[branchIdx];
      const sideSign = fk % 2 === 0 ? 1 : -1;
      const forkLen = Math.max(0.45, len * (0.28 + Math.random() * 0.16));
      const fdx = this.tmpDir.x * 0.68 + (rx * sideSign + ux * (Math.random() - 0.5)) * 0.72;
      const fdy = this.tmpDir.y * 0.68 + (ry * sideSign + uy * (Math.random() - 0.5)) * 0.72;
      const fdz = this.tmpDir.z * 0.68 + (rz * sideSign + uz * (Math.random() - 0.5)) * 0.72;

      for (let j = 0; j <= BOLT_FORK_SEGS; j++) {
        const ff = j / BOLT_FORK_SEGS;
        const jr = j === 0 ? 0 : (Math.random() - 0.5) * s.jitterAmp * 0.9;
        const ju = j === 0 ? 0 : (Math.random() - 0.5) * s.jitterAmp * 0.9;
        s.forkX[j] = bx0 + fdx * forkLen * ff + rx * jr + ux * ju;
        s.forkY[j] = by0 + fdy * forkLen * ff + ry * jr + uy * ju;
        s.forkZ[j] = bz0 + fdz * forkLen * ff + rz * jr + uz * ju;
      }
      for (let j = 0; j < BOLT_FORK_SEGS; j++) {
        const fhw = s.baseWidth * 0.52 * (1.0 - j / (BOLT_FORK_SEGS + 1));
        this.writeSegmentCross(
          s.positions, stripIdx,
          s.forkX[j], s.forkY[j], s.forkZ[j],
          s.forkX[j + 1], s.forkY[j + 1], s.forkZ[j + 1],
          rx, ry, rz, ux, uy, uz, fhw,
        );
        stripIdx += 2;
      }
    }

    s.posAttr.needsUpdate = true;
  }

  public spawn(params: {
    sx: number;
    sy: number;
    sz: number;
    ex: number;
    ey: number;
    ez: number;
    colorHex: number;
    segments?: number;
    forkCount?: number;
    width?: number;
    jitter?: number;
    duration?: number;
    delay?: number;
    realTime?: boolean;
  }): void {
    const s = this.slots[this.cursor];
    this.cursor = (this.cursor + 1) % this.slots.length;

    s.active = true;
    s.realTime = params.realTime ?? false;
    s.delay = params.delay ?? 0;
    s.age = 0;
    s.duration = Math.max(0.10, params.duration ?? 0.24);
    s.strobePeriod = 0.045 + Math.random() * 0.045;
    s.strobeTimer = 0;
    s.strobeLevel = 1.0;
    s.segments = Math.max(6, Math.min(BOLT_TRUNK_SEGS, params.segments ?? 8));
    s.forkCount = Math.max(0, Math.min(BOLT_MAX_FORKS, params.forkCount ?? 1));
    s.baseWidth = params.width ?? 0.14;
    s.jitterAmp = params.jitter ?? 0.42;
    s.sx = params.sx; s.sy = params.sy; s.sz = params.sz;
    s.ex = params.ex; s.ey = params.ey; s.ez = params.ez;

    this.regenerateGeometry(s);
    (s.mat.uniforms.uColor.value as THREE.Color).setHex(params.colorHex);
    s.mat.uniforms.uAlpha.value = 1.0;
    s.mesh.visible = s.delay <= 0;
  }

  public update(dt: number, realDt = dt): void {
    for (let i = 0; i < this.slots.length; i++) {
      const s = this.slots[i];
      if (!s.active) continue;
      const stepDt = s.realTime ? realDt : dt;
      if (s.delay > 0) {
        s.delay -= stepDt;
        if (s.delay <= 0) {
          s.delay = 0;
          s.mesh.visible = true;
        } else {
          continue;
        }
      }
      s.age += stepDt;
      if (s.age >= s.duration) {
        s.active = false;
        s.realTime = false;
        s.mesh.visible = false;
        continue;
      }
      s.strobeTimer += stepDt;
      if (s.strobeTimer >= s.strobePeriod) {
        s.strobeTimer -= s.strobePeriod;
        s.strobeLevel = 0.42 + Math.random() * 0.58;
        this.regenerateGeometry(s);
      }
      const t = s.age / s.duration;
      s.mat.uniforms.uAlpha.value = Math.pow(Math.max(0, 1 - t), 1.15) * s.strobeLevel;
    }
  }

  public clear(): void {
    for (let i = 0; i < this.slots.length; i++) {
      this.slots[i].active = false;
      this.slots[i].realTime = false;
      this.slots[i].delay = 0;
      this.slots[i].mesh.visible = false;
    }
  }

  public dispose(): void {
    for (let i = 0; i < this.slots.length; i++) {
      this.slots[i].geo.dispose();
      this.slots[i].mat.dispose();
    }
  }
}

// ----------------------------------------------------------------------------
// H8. SolarHaloPool — 精密星盘环 + 16 径向刻度齿 + 漆黑日蚀核盘
// ----------------------------------------------------------------------------

interface SolarHaloSlot {
  active: boolean;
  realTime: boolean;
  delay: number;
  age: number;
  duration: number;
  baseScale: number;
  group: THREE.Group;
  outerRing: THREE.Mesh;
  innerRing: THREE.Mesh;
  ticksMesh: THREE.Mesh;
  eclipseDisc: THREE.Mesh;
  ringMat: THREE.ShaderMaterial;
  discMat: THREE.ShaderMaterial;
}

class SolarHaloPool {
  public readonly group = new THREE.Group();
  private readonly outerRingGeo: THREE.BufferGeometry;
  private readonly innerRingGeo: THREE.BufferGeometry;
  private readonly ticksGeo: THREE.BufferGeometry;
  private readonly discGeo: THREE.BufferGeometry;
  private readonly slots: SolarHaloSlot[] = [];
  private cursor = 0;

  constructor(capacity: number) {
    this.group.name = 'SolarHaloPool';
    this.outerRingGeo = new THREE.TorusGeometry(1.0, 0.0165, 8, 72);
    this.innerRingGeo = new THREE.TorusGeometry(0.80, 0.0085, 8, 64);
    this.ticksGeo = this.createRadialTicksGeo(16);
    this.discGeo = new THREE.CircleGeometry(0.74, 48);

    for (let i = 0; i < capacity; i++) {
      const grp = new THREE.Group();
      grp.visible = false;

      const ringMat = new THREE.ShaderMaterial({
        uniforms: {
          uProgress: { value: 0 },
          uColor: { value: new THREE.Color(0xff981a) },
        },
        vertexShader: /* glsl */ `
          varying vec3 vLocalPos;
          void main() {
            vLocalPos = position;
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          }
        `,
        fragmentShader: /* glsl */ `
          precision highp float;
          uniform float uProgress;
          uniform vec3 uColor;
          varying vec3 vLocalPos;
          void main() {
            float ang = atan(vLocalPos.y, vLocalPos.x);
            float notch = 0.72 + 0.28 * sin(ang * 16.0);
            float fade = pow(max(1.0 - smoothstep(0.55, 1.0, uProgress), 0.0001), 1.35);
            vec3 col = min(mix(uColor, vec3(1.0, 0.84, 0.44), 0.18) * 1.28, vec3(1.48));
            float alpha = clamp(notch * fade * 0.64, 0.0, 0.64);
            if (alpha <= 0.01) discard;
            gl_FragColor = vec4(col * alpha, alpha);
          }
        `,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
      });

      const discMat = new THREE.ShaderMaterial({
        uniforms: {
          uProgress: { value: 0 },
          uColor: { value: new THREE.Color(0xff981a) },
        },
        vertexShader: /* glsl */ `
          varying vec2 vUv;
          void main() {
            vUv = uv;
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          }
        `,
        fragmentShader: /* glsl */ `
          precision highp float;
          uniform float uProgress;
          uniform vec3 uColor;
          varying vec2 vUv;
          void main() {
            vec2 p = vUv * 2.0 - 1.0;
            float r = length(p);
            if (r > 1.0) discard;
            float fade = pow(max(1.0 - smoothstep(0.58, 1.0, uProgress), 0.0001), 1.4);
            float corona = smoothstep(0.90, 0.99, r);
            vec3 voidBlack = vec3(0.006, 0.005, 0.009);
            vec3 rimCol = min(mix(uColor, vec3(1.0, 0.84, 0.44), 0.20) * 1.42, vec3(1.52));
            vec3 col = mix(voidBlack, rimCol, corona);
            float alpha = clamp((0.92 - r * 0.06) * fade, 0.0, 0.92);
            gl_FragColor = vec4(col, alpha);
          }
        `,
        transparent: true,
        depthWrite: false,
        blending: THREE.NormalBlending,
        side: THREE.DoubleSide,
      });

      const outerRing = new THREE.Mesh(this.outerRingGeo, ringMat);
      outerRing.renderOrder = 14;
      const innerRing = new THREE.Mesh(this.innerRingGeo, ringMat);
      innerRing.renderOrder = 14;
      const ticksMesh = new THREE.Mesh(this.ticksGeo, ringMat);
      ticksMesh.renderOrder = 14;
      const eclipseDisc = new THREE.Mesh(this.discGeo, discMat);
      eclipseDisc.renderOrder = 13;

      grp.add(eclipseDisc, outerRing, innerRing, ticksMesh);
      this.group.add(grp);

      this.slots.push({
        active: false,
        realTime: false,
        delay: 0,
        age: 0,
        duration: 0.95,
        baseScale: 3.4,
        group: grp,
        outerRing,
        innerRing,
        ticksMesh,
        eclipseDisc,
        ringMat,
        discMat,
      });
    }
  }

  private createRadialTicksGeo(count: number): THREE.BufferGeometry {
    // 锐利锥削星盘菱针刻度（彻底替代粗笨 BoxGeometry 方块）
    const parts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < count; i++) {
      const ang = (i / count) * Math.PI * 2;
      const isMajor = i % 4 === 0;
      const isMid = i % 2 === 0;
      const lenOut = isMajor ? 0.42 : isMid ? 0.25 : 0.14;
      const lenIn = isMajor ? 0.12 : isMid ? 0.07 : 0.04;
      const halfW = isMajor ? 0.036 : isMid ? 0.025 : 0.016;
      const halfZ = isMajor ? 0.012 : 0.009;

      const s = new THREE.Shape();
      s.moveTo(0, 1.0 + lenOut);
      s.lineTo(halfW, 1.0);
      s.lineTo(0, 1.0 - lenIn);
      s.lineTo(-halfW, 1.0);
      s.closePath();
      const needle = new THREE.ExtrudeGeometry(s, { depth: halfZ * 2, bevelEnabled: false });
      needle.translate(0, 0, -halfZ);
      needle.rotateZ(ang);
      parts.push(needle);
    }
    // 极细中层罗盘虚线参考环
    parts.push(new THREE.TorusGeometry(0.90, 0.0055, 6, 64));
    return mergeSimpleGeometries(parts);
  }

  public spawn(params: {
    px: number;
    py: number;
    pz: number;
    quat: THREE.Quaternion;
    radius: number;
    colorHex: number;
    showEclipseDisc: boolean;
    duration?: number;
    delay?: number;
    realTime?: boolean;
  }): void {
    const s = this.slots[this.cursor];
    this.cursor = (this.cursor + 1) % this.slots.length;

    s.active = true;
    s.realTime = params.realTime ?? false;
    s.delay = params.delay ?? 0;
    s.age = 0;
    s.duration = Math.max(0.24, params.duration ?? 0.95);
    s.baseScale = params.radius;

    s.group.position.set(params.px, params.py, params.pz);
    s.group.quaternion.copy(params.quat);
    s.group.scale.setScalar(s.baseScale * 0.2);
    s.group.visible = s.delay <= 0;
    s.eclipseDisc.visible = params.showEclipseDisc;

    (s.ringMat.uniforms.uColor.value as THREE.Color).setHex(params.colorHex);
    s.ringMat.uniforms.uProgress.value = 0;
    (s.discMat.uniforms.uColor.value as THREE.Color).setHex(params.colorHex);
    s.discMat.uniforms.uProgress.value = 0;
  }

  public update(dt: number, realDt = dt): void {
    for (let i = 0; i < this.slots.length; i++) {
      const s = this.slots[i];
      if (!s.active) continue;
      const stepDt = s.realTime ? realDt : dt;
      if (s.delay > 0) {
        s.delay -= stepDt;
        if (s.delay <= 0) {
          s.delay = 0;
          s.group.visible = true;
        } else {
          continue;
        }
      }
      s.age += stepDt;
      if (s.age >= s.duration) {
        s.active = false;
        s.realTime = false;
        s.group.visible = false;
        continue;
      }
      const t = s.age / s.duration;
      const open = Math.min(1.0, t / 0.14);
      const easeOpen = 1.0 - Math.pow(Math.max(0, 1.0 - open), 3.0);
      s.group.scale.setScalar(s.baseScale * (0.28 + easeOpen * 0.72 + t * 0.08));
      s.outerRing.rotation.z += stepDt * 0.92;
      s.ticksMesh.rotation.z += stepDt * 0.92;
      s.innerRing.rotation.z -= stepDt * 1.48;
      s.ringMat.uniforms.uProgress.value = t;
      s.discMat.uniforms.uProgress.value = t;
    }
  }

  public clear(): void {
    for (let i = 0; i < this.slots.length; i++) {
      this.slots[i].active = false;
      this.slots[i].realTime = false;
      this.slots[i].delay = 0;
      this.slots[i].group.visible = false;
    }
  }

  public dispose(): void {
    this.outerRingGeo.dispose();
    this.innerRingGeo.dispose();
    this.ticksGeo.dispose();
    this.discGeo.dispose();
    for (let i = 0; i < this.slots.length; i++) {
      this.slots[i].ringMat.dispose();
      this.slots[i].discMat.dispose();
    }
  }
}

// ============================================================================
// 10. VfxManager 主类 (IVfxManager)
// ============================================================================

const SPARK_CAPACITY = 640;
const SMOKE_CAPACITY = 192;
const DEBRIS_CAPACITY = 192;
const MUZZLE_RING_CAPACITY = 18;
const RIFT_SLASH_CAPACITY = 4;
const FLOOR_SCORCH_CAPACITY = 24;
const PROJECTILE_CAPACITY = 48;
const AFTERIMAGE_CAPACITY = 16;
const SHOCKWAVE_CAPACITY = 14;
const BEAM_CAPACITY = 12;
const WAVE_CAPACITY = 6;
const LIGHT_POOL_SIZE = 4;

export class VfxManager implements IVfxManager {
  private readonly root = new THREE.Group();
  private readonly slashTrails = new Map<string, SlashRibbon>();
  private readonly smokePool: VolumetricSmokePool;
  private readonly debrisPool: MetalDebrisPool;
  private readonly muzzleRingPool: MuzzleShockRingPool;
  private readonly riftSlashPool: SpatialRiftSlashPool;
  private readonly floorScorchPool: FloorScorchDecalPool;
  private readonly crescentPool: CrescentRibbonPool;
  private readonly shockConePool: ShockConePool;
  private readonly barrierPool: BarrierGeoPool;
  private readonly craterSpikePool: CraterSpikePool;
  private readonly diamondEchoPool: DiamondAfterimagePool;
  private readonly riftLinePool: RiftLinePool;
  private readonly lightningPool: LightningBoltPool;
  private readonly solarHaloPool: SolarHaloPool;
  private readonly sparkPool: MoltenSparkPool;
  private readonly shardPool: InstancedParticlePool;
  private readonly blastPool: InstancedParticlePool;

  // 等离子弹丸 InstancedMesh
  private readonly projMesh: THREE.InstancedMesh;
  private readonly projSlots: ProjectileSlot[] = [];
  private readonly projMap = new Map<number, number>();
  private readonly projAlpha: Float32Array;
  private readonly projColor: Float32Array;
  private readonly projAlphaAttr: THREE.InstancedBufferAttribute;
  private readonly projColorAttr: THREE.InstancedBufferAttribute;

  // 冲刺速度残影 InstancedMesh
  private readonly afterimageMesh: THREE.InstancedMesh;
  private readonly afterimageSlots: AfterimageSlot[] = [];
  private readonly afterimageAlpha: Float32Array;
  private readonly afterimageColor: Float32Array;
  private readonly afterimageAlphaAttr: THREE.InstancedBufferAttribute;
  private readonly afterimageColorAttr: THREE.InstancedBufferAttribute;
  private afterimageCursor = 0;
  private readonly lastAfterimagePos = new Map<
    string,
    { valid: boolean; x: number; y: number; z: number }
  >();

  // 3D 超音速扩散冲击波圆环 InstancedMesh
  private readonly shockMesh: THREE.InstancedMesh;
  private readonly shockSlots: ShockwaveSlot[] = [];
  private readonly shockAlpha: Float32Array;
  private readonly shockColor: Float32Array;
  private readonly shockProg: Float32Array;
  private readonly shockAlphaAttr: THREE.InstancedBufferAttribute;
  private readonly shockColorAttr: THREE.InstancedBufferAttribute;
  private readonly shockProgAttr: THREE.InstancedBufferAttribute;
  private shockCursor = 0;

  // 12 组双层高压冲击束池
  private readonly beams: BeamSlot[] = [];
  private beamCursor = 0;

  // 双机/多席位单拳蓄能电浆脉冲环（Map<slot|id> 隔离，彻底根治镜像战串台）
  private readonly chargeVisuals = new Map<string, ChargeVisual>();
  private readonly chargePlaneGeo: THREE.PlaneGeometry;

  // 冲击波能量刃池
  private readonly waves: EnergyWaveSlot[] = [];
  private waveCursor = 0;

  // 4 盏受控动态特效点光源池 (decay = 2, distance = 11, 峰值 <= 3.2)
  private readonly lightPool: DynamicLightSlot[] = [];
  private lightCursor = 0;

  private elapsedTime = 0;
  private backdropTime = 0;
  private readonly sharedGeos: THREE.BufferGeometry[] = [];
  private readonly sharedMats: THREE.Material[] = [];

  // 复用临时数学对象，彻底零 GC
  private readonly tmpVecA = new THREE.Vector3();
  private readonly tmpVecB = new THREE.Vector3();
  private readonly tmpDir = new THREE.Vector3();
  private readonly tmpTipDelta = new THREE.Vector3();
  private readonly tmpQuat = new THREE.Quaternion();
  private readonly tmpScale = new THREE.Vector3();
  private readonly tmpMat = new THREE.Matrix4();
  private readonly tmpColor = new THREE.Color();
  private readonly tmpEuler = new THREE.Euler(0, 0, 0, 'YXZ');
  private readonly whiteColor = new THREE.Color(0xffffff);
  private readonly coldAirColor = new THREE.Color(0xdcefff);
  private readonly moltenAmberColor = new THREE.Color(0xff9224);
  private readonly fistVioletColor = new THREE.Color(0xb44cff);
  private readonly fistGoldColor = new THREE.Color(0xff981a);
  private readonly darkMetalColor = new THREE.Color(0x1f2530);
  private readonly gunmetalColor = new THREE.Color(0x647285);
  private readonly concreteGrayColor = new THREE.Color(0x4b5360);
  private readonly concreteDarkColor = new THREE.Color(0x2a303b);
  private readonly upAxis = new THREE.Vector3(0, 1, 0);
  private readonly xAxis = new THREE.Vector3(1, 0, 0);
  private readonly zAxis = new THREE.Vector3(0, 0, 1);
  private readonly tmpVfxDir = new THREE.Vector3();
  private readonly tmpVfxRight = new THREE.Vector3();
  private readonly tmpVfxOrthoUp = new THREE.Vector3();
  private readonly tmpVfxRotMat = new THREE.Matrix4();
  private readonly tmpVfxQuat = new THREE.Quaternion();
  private readonly tmpVfxRoll = new THREE.Quaternion();
  private readonly tmpVfxPitch = new THREE.Quaternion();

  constructor(scene: THREE.Scene) {
    this.root.name = 'CyberVfxRoot';
    scene.add(this.root);

    // 1. 精简凌厉拳风撕裂弧带 (预热 p1/p2 双席，任意新 slot/id 按需独立创建绝不串台, renderOrder = 13)
    this.getOrCreateSlashTrail('p1', 0xc8a4ff);
    this.getOrCreateSlashTrail('p2', 0xffe0a8);

    // 2. 雨雾水汽尘埃与暗黑重击烟团池 (192 实例, renderOrder = 11, 距相机 < 2.8m 平滑淡出)
    this.smokePool = new VolumetricSmokePool(SMOKE_CAPACITY, 11);
    this.root.add(this.smokePool.mesh);

    // 3. PBR 实体受光金属碎甲与混凝土碎石池 (192 实例, 1 DrawCall, renderOrder = 13)
    this.debrisPool = new MetalDebrisPool(DEBRIS_CAPACITY, 13);
    this.root.add(this.debrisPool.mesh);

    // 4. 白色/冷青超音速空气音爆环池 (18 实例, renderOrder = 15)
    this.muzzleRingPool = new MuzzleShockRingPool(MUZZLE_RING_CAPACITY, 15);
    this.root.add(this.muzzleRingPool.mesh);

    // 4B. 雷电将军级空间撕裂斜斩裂隙池 (4 组, NormalBlending 黑芯 + 紫/金电弧裂边, renderOrder = 16)
    this.riftSlashPool = new SpatialRiftSlashPool(RIFT_SLASH_CAPACITY, 16);
    this.root.add(this.riftSlashPool.group);

    // 4C. 停机坪整局留存焦坑裂纹/犁地拖痕贴花池 (24 实例, y = 0.022, renderOrder = 2)
    this.floorScorchPool = new FloorScorchDecalPool(FLOOR_SCORCH_CAPACITY, 2);
    this.root.add(this.floorScorchPool.mesh);

    // 4D. v5.5 八大结构化 3D 几何特效池 (H1-H8: 覆盖全部 33 种 VfxPresetId)
    this.crescentPool = new CrescentRibbonPool(20);
    this.shockConePool = new ShockConePool(12);
    this.barrierPool = new BarrierGeoPool(8);
    this.craterSpikePool = new CraterSpikePool(64, 10);
    this.diamondEchoPool = new DiamondAfterimagePool(24);
    this.riftLinePool = new RiftLinePool(36);
    this.lightningPool = new LightningBoltPool(24);
    this.solarHaloPool = new SolarHaloPool(4);
    this.root.add(
      this.crescentPool.group,
      this.shockConePool.group,
      this.barrierPool.group,
      this.craterSpikePool.mesh,
      this.diamondEchoPool.group,
      this.riftLinePool.group,
      this.lightningPool.group,
      this.solarHaloPool.group,
    );

    // 5. 橘金热熔金属火星雨专精池 (640 实例, 亮金白芯 + 炽橘红尾 + 弹跳微光, renderOrder = 18)
    this.sparkPool = new MoltenSparkPool(SPARK_CAPACITY, 18);

    // 6. 六边形护盾晶体碎片池 (192) & 紧致防白屏爆炸火球核池 (96)
    const shardGeo = new THREE.CylinderGeometry(0.16, 0.16, 0.03, 6);
    this.shardPool = new InstancedParticlePool(
      shardGeo,
      createInstancedGlowMaterial(1.32, 1.4, 1.52, 0.04),
      192,
      8,
      false,
    );

    const blastGeo = new THREE.IcosahedronGeometry(0.48, 1);
    this.blastPool = new InstancedParticlePool(
      blastGeo,
      createInstancedGlowMaterial(1.35, 1.7, 1.52, 0.0),
      96,
      8,
      false,
    );
    this.root.add(this.sparkPool.mesh, this.shardPool.mesh, this.blastPool.mesh);

    // 7. 等离子弹丸池 (48 枚 InstancedMesh, renderOrder = 14)
    const projGeo = new THREE.CapsuleGeometry(0.12, 0.85, 4, 8);
    this.projAlpha = new Float32Array(PROJECTILE_CAPACITY);
    this.projColor = new Float32Array(PROJECTILE_CAPACITY * 3);
    this.projAlphaAttr = new THREE.InstancedBufferAttribute(this.projAlpha, 1);
    this.projColorAttr = new THREE.InstancedBufferAttribute(this.projColor, 3);
    projGeo.setAttribute('aAlpha', this.projAlphaAttr);
    projGeo.setAttribute('aColor', this.projColorAttr);
    const projMat = createInstancedGlowMaterial(1.68, 0, 1.85, 0.12);
    this.projMesh = new THREE.InstancedMesh(projGeo, projMat, PROJECTILE_CAPACITY);
    this.projMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.projMesh.frustumCulled = false;
    this.projMesh.renderOrder = 14;
    this.tmpMat.makeScale(0, 0, 0);
    for (let i = 0; i < PROJECTILE_CAPACITY; i++) {
      this.projMesh.setMatrixAt(i, this.tmpMat);
      this.projSlots.push({
        active: false,
        logicId: -1,
        px: 0,
        py: 0,
        pz: 0,
        vx: 0,
        vy: 0,
        vz: 1,
        radius: 0.2,
        length: 1.0,
        r: 1,
        g: 1,
        b: 1,
      });
    }
    this.projMesh.instanceMatrix.needsUpdate = true;
    this.root.add(this.projMesh);

    // 8. 冲刺速度残影分身池 (16 实例 InstancedMesh, 锐利窄边清透剪影不拖糊, renderOrder = 6)
    const afterGeo = this.createSilhouetteProxyGeometry();
    this.afterimageAlpha = new Float32Array(AFTERIMAGE_CAPACITY);
    this.afterimageColor = new Float32Array(AFTERIMAGE_CAPACITY * 3);
    this.afterimageAlphaAttr = new THREE.InstancedBufferAttribute(this.afterimageAlpha, 1);
    this.afterimageColorAttr = new THREE.InstancedBufferAttribute(this.afterimageColor, 3);
    afterGeo.setAttribute('aAlpha', this.afterimageAlphaAttr);
    afterGeo.setAttribute('aColor', this.afterimageColorAttr);
    const afterMat = createInstancedGlowMaterial(0.95, 3.6, 1.12, 0.0, 0.0, THREE.FrontSide);
    this.afterimageMesh = new THREE.InstancedMesh(afterGeo, afterMat, AFTERIMAGE_CAPACITY);
    this.afterimageMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.afterimageMesh.frustumCulled = false;
    this.afterimageMesh.renderOrder = 6;
    for (let i = 0; i < AFTERIMAGE_CAPACITY; i++) {
      this.afterimageMesh.setMatrixAt(i, this.tmpMat);
      this.afterimageSlots.push({
        active: false,
        age: 0,
        maxAge: 0.135,
        px: 0,
        py: 0,
        pz: 0,
        yaw: 0,
        pitch: 0.4,
        r: 0.82,
        g: 0.90,
        b: 1.0,
      });
    }
    this.afterimageMesh.instanceMatrix.needsUpdate = true;
    this.root.add(this.afterimageMesh);

    // 9. 3D 超音速空气扩散冲击波圆环池 (14 实例 InstancedMesh, 干净冷白压缩气浪, renderOrder = 5)
    const shockGeo = new THREE.PlaneGeometry(2.0, 2.0);
    shockGeo.rotateX(-Math.PI * 0.5);
    this.shockAlpha = new Float32Array(SHOCKWAVE_CAPACITY);
    this.shockColor = new Float32Array(SHOCKWAVE_CAPACITY * 3);
    this.shockProg = new Float32Array(SHOCKWAVE_CAPACITY);
    this.shockAlphaAttr = new THREE.InstancedBufferAttribute(this.shockAlpha, 1);
    this.shockColorAttr = new THREE.InstancedBufferAttribute(this.shockColor, 3);
    this.shockProgAttr = new THREE.InstancedBufferAttribute(this.shockProg, 1);
    shockGeo.setAttribute('aAlpha', this.shockAlphaAttr);
    shockGeo.setAttribute('aColor', this.shockColorAttr);
    shockGeo.setAttribute('aProgress', this.shockProgAttr);
    const shockMat = createSupersonicShockwaveMaterial();
    this.shockMesh = new THREE.InstancedMesh(shockGeo, shockMat, SHOCKWAVE_CAPACITY);
    this.shockMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.shockMesh.frustumCulled = false;
    this.shockMesh.renderOrder = 5;
    for (let i = 0; i < SHOCKWAVE_CAPACITY; i++) {
      this.shockMesh.setMatrixAt(i, this.tmpMat);
      this.shockSlots.push({
        active: false,
        realTime: false,
        age: 0,
        duration: 0.36,
        maxRadius: 6,
        pos: new THREE.Vector3(),
        quat: new THREE.Quaternion(),
        r: 0.88,
        g: 0.95,
        b: 1.0,
      });
    }
    this.shockMesh.instanceMatrix.needsUpdate = true;
    this.root.add(this.shockMesh);

    // 10. 12 组双层电离冲击光束 + 首尾高亮能量球核 (renderOrder = 15)
    const beamCylGeo = new THREE.CylinderGeometry(1, 1, 1, 14, 1, true);
    beamCylGeo.translate(0, 0.5, 0);
    const capSphereGeo = new THREE.SphereGeometry(1, 12, 10);
    this.sharedGeos.push(beamCylGeo, capSphereGeo);

    for (let i = 0; i < BEAM_CAPACITY; i++) {
      const grp = new THREE.Group();
      grp.visible = false;
      const mat = createBeamMaterial(0xa63eff, 0xffffff);
      const cyl = new THREE.Mesh(beamCylGeo, mat);
      cyl.renderOrder = 15;
      cyl.frustumCulled = false;

      const capMat = new THREE.MeshBasicMaterial({
        color: new THREE.Color(0xffffff).multiplyScalar(1.48),
        transparent: true,
        opacity: 0,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      });
      const startCap = new THREE.Mesh(capSphereGeo, capMat);
      startCap.renderOrder = 15;
      const endCap = new THREE.Mesh(capSphereGeo, capMat);
      endCap.renderOrder = 15;

      grp.add(cyl, startCap, endCap);
      this.root.add(grp);
      this.beams.push({
        active: false,
        age: 0,
        duration: 0.32,
        baseRadius: 0.30,
        group: grp,
        cylinder: cyl,
        mat,
        startCap,
        endCap,
        capMat,
      });
    }

    // 11. 单拳蓄能紧致电浆脉冲环（双交叉体积片，Map 按席位/机体 ID 独立隔离防镜像战串台）
    //     彻底关闭冗余红色全图瞄准激光线
    this.chargePlaneGeo = new THREE.PlaneGeometry(1.55, 1.55);
    this.sharedGeos.push(this.chargePlaneGeo);

    // 预热双席 p1 / p2（兼容旧调用传 valkyrie / ronin 或任意新 key 按需惰性创建）
    this.getOrCreateChargeVisual('p1', 0xb44cff);
    this.getOrCreateChargeVisual('p2', 0xff981a);

    // 12. 6 组压缩气浪/拳压能量波 (renderOrder = 14)
    const waveGeo = this.createCrescentWaveGeometry();
    this.sharedGeos.push(waveGeo);
    for (let i = 0; i < WAVE_CAPACITY; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: new THREE.Color(0xdcefff).multiplyScalar(1.42),
        transparent: true,
        opacity: 0,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
      });
      const mesh = new THREE.Mesh(waveGeo, mat);
      mesh.visible = false;
      mesh.renderOrder = 14;
      mesh.frustumCulled = false;
      this.root.add(mesh);
      this.waves.push({
        active: false,
        age: 0,
        duration: 0.55,
        speed: 26,
        dir: new THREE.Vector3(0, 0, 1),
        mesh,
        mat,
        baseColor: new THREE.Color(0xdcefff),
      });
    }

    // 13. 4 盏受控动态特效点光源池 (强制 decay: 2, distance: 11, 峰值 <= 3.2 绝不洗白楼顶)
    for (let i = 0; i < LIGHT_POOL_SIZE; i++) {
      const light = new THREE.PointLight(0xffffff, 0, 11, 2);
      light.position.set(0, -100, 0);
      this.root.add(light);
      this.lightPool.push({
        light,
        age: 1,
        duration: 0.28,
        peakIntensity: 0,
      });
    }
  }

  /** 构建轻量化人形机甲速度残影代理几何体 */
  private createSilhouetteProxyGeometry(): THREE.BufferGeometry {
    const pts = [
      new THREE.Vector2(0.01, 0.0),
      new THREE.Vector2(0.36, 0.15),
      new THREE.Vector2(0.28, 1.35),
      new THREE.Vector2(0.42, 2.05),
      new THREE.Vector2(0.30, 2.48),
      new THREE.Vector2(0.76, 3.18),
      new THREE.Vector2(0.58, 3.52),
      new THREE.Vector2(0.24, 3.72),
      new THREE.Vector2(0.26, 4.05),
      new THREE.Vector2(0.01, 4.22),
    ];
    return new THREE.LatheGeometry(pts, 10);
  }

  /** 构建凌厉弯曲的新月压缩拳压能量波几何体 */
  private createCrescentWaveGeometry(): THREE.BufferGeometry {
    const shape = new THREE.Shape();
    shape.moveTo(-1.0, -0.14);
    shape.quadraticCurveTo(0.0, 0.62, 1.0, -0.14);
    shape.quadraticCurveTo(0.0, 0.24, -1.0, -0.14);
    const geo = new THREE.ExtrudeGeometry(shape, {
      depth: 0.10,
      bevelEnabled: false,
      curveSegments: 10,
    });
    geo.translate(0, 0, -0.05);
    geo.rotateX(Math.PI * 0.5);
    return geo;
  }

  private triggerDynamicLight(
    x: number,
    y: number,
    z: number,
    colorHex: number,
    peakIntensity: number,
    duration = 0.26,
  ): void {
    const slot = this.lightPool[this.lightCursor];
    this.lightCursor = (this.lightCursor + 1) % LIGHT_POOL_SIZE;
    const clampedPeak = Math.min(2.0, peakIntensity * 0.18);
    slot.light.position.set(x, Math.max(0.55, y), z);
    slot.light.color.setHex(colorHex);
    slot.light.intensity = clampedPeak;
    slot.peakIntensity = clampedPeak;
    slot.duration = duration;
    slot.age = 0;
  }

  // --------------------------------------------------------------------------
  // IVfxManager 对外方法实现
  // --------------------------------------------------------------------------

  private getOrCreateSlashTrail(key: MatchSlot | string, defaultHex = 0xc8a4ff): SlashRibbon {
    const id = String(key);
    let trail = this.slashTrails.get(id);
    if (!trail) {
      trail = new SlashRibbon(defaultHex);
      this.slashTrails.set(id, trail);
      this.root.add(trail.mesh);
    }
    return trail;
  }

  private getOrCreateChargeVisual(key: MatchSlot | string, defaultHex = 0xb44cff): ChargeVisual {
    const id = String(key);
    let cv = this.chargeVisuals.get(id);
    if (!cv) {
      const group = new THREE.Group();
      group.visible = false;
      const ringMat = createChargeRingMaterial(defaultHex);

      const ringMeshA = new THREE.Mesh(this.chargePlaneGeo, ringMat);
      ringMeshA.renderOrder = 15;

      const ringMeshB = new THREE.Mesh(this.chargePlaneGeo, ringMat);
      ringMeshB.rotation.y = Math.PI * 0.5;
      ringMeshB.rotation.z = Math.PI * 0.25;
      ringMeshB.renderOrder = 15;

      group.add(ringMeshA, ringMeshB);
      this.root.add(group);
      cv = {
        group,
        ringMeshA,
        ringMeshB,
        ringMat,
        lastSparkTime: -1,
        lastLightTime: -1,
        active: false,
      };
      this.chargeVisuals.set(id, cv);
    }
    return cv;
  }

  private getOrCreateAfterimagePos(
    key: MatchSlot | string,
  ): { valid: boolean; x: number; y: number; z: number } {
    const id = String(key);
    let entry = this.lastAfterimagePos.get(id);
    if (!entry) {
      entry = { valid: false, x: 0, y: 0, z: 0 };
      this.lastAfterimagePos.set(id, entry);
    }
    return entry;
  }

  public updateSlashTrail(
    unitId: MatchSlot | MechaId,
    bladeBase: THREE.Vector3,
    bladeTip: THREE.Vector3,
    active: boolean,
    colorHex?: number,
  ): void {
    // 保留旧 valkyrie/ronin 配色并兼容任意新机自定义 colorHex
    const windHex =
      colorHex !== undefined
        ? colorHex === 0xffd700
          ? 0xffe0a8
          : colorHex
        : unitId === 'valkyrie' || unitId === 'p1'
          ? 0xc8a4ff
          : 0xffe0a8;

    const trail = this.getOrCreateSlashTrail(unitId, windHex);
    const distSq = trail.sample(
      bladeBase,
      bladeTip,
      active,
      windHex,
      this.tmpTipDelta,
    );

    // 极高速重拳/旋风踢挥出瞬间沿切线带出 1 粒细锐橘金余火，强化钢铁摩擦空气质感
    if (active && distSq > 0.18) {
      const invLen = 1.0 / Math.sqrt(distSq);
      const tx = this.tmpTipDelta.x * invLen;
      const ty = this.tmpTipDelta.y * invLen;
      const tz = this.tmpTipDelta.z * invLen;
      const spd = 8.0 + Math.random() * 6.5;

      this.sparkPool.emit({
        px: bladeTip.x + (Math.random() - 0.5) * 0.06,
        py: Math.max(0.12, bladeTip.y + (Math.random() - 0.5) * 0.06),
        pz: bladeTip.z + (Math.random() - 0.5) * 0.06,
        vx: tx * spd + (Math.random() - 0.5) * 2.4,
        vy: ty * spd + 0.8 + Math.random() * 2.0,
        vz: tz * spd + (Math.random() - 0.5) * 2.4,
        maxAge: 0.14 + Math.random() * 0.12,
        scaleStart: 0.52 + Math.random() * 0.30,
        scaleEnd: 0.06,
        gravity: 17.0,
        drag: 2.2,
        tintMix: 0.0,
      });
    }
  }

  public clearSlashTrail(unitId: MatchSlot | MechaId): void {
    this.slashTrails.get(String(unitId))?.clear();
  }

  public spawnProjectile(
    id: number,
    pos: ReadonlyVec3,
    vel: ReadonlyVec3,
    colorHex: number,
    radius = 0.18,
    length = 1.15,
  ): void {
    let slotIdx = this.projMap.get(id);
    if (slotIdx === undefined) {
      for (let i = 0; i < PROJECTILE_CAPACITY; i++) {
        if (!this.projSlots[i].active) {
          slotIdx = i;
          break;
        }
      }
      if (slotIdx === undefined) {
        slotIdx = 0;
        if (this.projSlots[slotIdx].active) {
          this.projMap.delete(this.projSlots[slotIdx].logicId);
        }
      }
      this.projMap.set(id, slotIdx);
    }

    const s = this.projSlots[slotIdx];
    this.tmpColor.setHex(colorHex);
    s.active = true;
    s.logicId = id;
    s.px = pos.x;
    s.py = pos.y;
    s.pz = pos.z;
    s.vx = vel.x;
    s.vy = vel.y;
    s.vz = vel.z;
    s.radius = radius;
    s.length = length;
    s.r = this.tmpColor.r;
    s.g = this.tmpColor.g;
    s.b = this.tmpColor.b;
    this.syncProjectileMatrix(slotIdx);
  }

  public updateProjectile(id: number, pos: ReadonlyVec3, vel: ReadonlyVec3): void {
    const slotIdx = this.projMap.get(id);
    if (slotIdx === undefined) return;
    const s = this.projSlots[slotIdx];
    if (!s.active) return;
    s.px = pos.x;
    s.py = pos.y;
    s.pz = pos.z;
    s.vx = vel.x;
    s.vy = vel.y;
    s.vz = vel.z;
    this.syncProjectileMatrix(slotIdx);
  }

  private syncProjectileMatrix(idx: number): void {
    const s = this.projSlots[idx];
    this.tmpVecA.set(s.px, s.py, s.pz);
    this.tmpDir.set(s.vx, s.vy, s.vz);
    if (this.tmpDir.lengthSq() > 1e-5) {
      this.tmpDir.normalize();
      this.tmpQuat.setFromUnitVectors(this.upAxis, this.tmpDir);
    } else {
      this.tmpQuat.identity();
    }
    this.tmpScale.set(s.radius * 4.8, s.length, s.radius * 4.8);
    this.tmpMat.compose(this.tmpVecA, this.tmpQuat, this.tmpScale);
    this.projMesh.setMatrixAt(idx, this.tmpMat);
    this.projAlpha[idx] = 1.0;
    const ci = idx * 3;
    this.projColor[ci] = s.r;
    this.projColor[ci + 1] = s.g;
    this.projColor[ci + 2] = s.b;
    this.projMesh.instanceMatrix.needsUpdate = true;
    this.projAlphaAttr.needsUpdate = true;
    this.projColorAttr.needsUpdate = true;
  }

  public removeProjectile(
    id: number,
    explode = false,
    impactNormal?: ReadonlyVec3,
  ): void {
    const slotIdx = this.projMap.get(id);
    if (slotIdx === undefined) return;
    this.projMap.delete(id);
    const s = this.projSlots[slotIdx];

    if (explode && s.active) {
      const norm = impactNormal ?? { x: -s.vx, y: 0.4, z: -s.vz };
      this.spawnHitSparks({ x: s.px, y: s.py, z: s.pz }, norm, 0xff9224, 18, 1.0);
      this.spawnSmokeBurst({ x: s.px, y: s.py, z: s.pz }, 3, 0.45);
      this.triggerDynamicLight(s.px, s.py, s.pz, 0xff9224, 5.8, 0.15);
    }

    s.active = false;
    s.logicId = -1;
    this.projAlpha[slotIdx] = 0;
    this.tmpMat.makeScale(0, 0, 0);
    this.projMesh.setMatrixAt(slotIdx, this.tmpMat);
    this.projMesh.instanceMatrix.needsUpdate = true;
    this.projAlphaAttr.needsUpdate = true;
  }

  public spawnBeam(
    origin: ReadonlyVec3,
    end: ReadonlyVec3,
    colorHex: number,
    radius = 0.32,
    duration = 0.30,
  ): void {
    const b = this.beams[this.beamCursor];
    this.beamCursor = (this.beamCursor + 1) % BEAM_CAPACITY;

    this.tmpVecA.set(origin.x, origin.y, origin.z);
    this.tmpVecB.set(end.x, end.y, end.z);
    this.tmpDir.subVectors(this.tmpVecB, this.tmpVecA);
    const rawLen = this.tmpDir.length();
    if (rawLen > 1e-5) {
      this.tmpDir.multiplyScalar(1 / rawLen);
    } else {
      this.tmpDir.set(0, 0, 1);
    }
    const len = Math.max(0.2, rawLen);

    b.active = true;
    b.age = 0;
    b.duration = Math.max(0.08, duration);
    b.baseRadius = Math.min(0.42, radius);

    b.group.visible = true;
    b.group.position.copy(this.tmpVecA);
    b.group.quaternion.setFromUnitVectors(this.upAxis, this.tmpDir);

    b.cylinder.scale.set(b.baseRadius, len, b.baseRadius);
    b.startCap.position.set(0, 0, 0);
    b.startCap.scale.setScalar(b.baseRadius * 1.18);
    b.endCap.position.set(0, len, 0);
    b.endCap.scale.setScalar(b.baseRadius * 1.42);

    (b.mat.uniforms.uOuterColor.value as THREE.Color).setHex(colorHex);
    (b.mat.uniforms.uAlpha.value as number) = 1.0;
    b.capMat.color.setHex(colorHex).lerp(this.whiteColor, 0.35).multiplyScalar(1.48);
    b.capMat.opacity = 0.84;

    // 起点冷白超音速空气音爆环 + 湿气喷射
    this.spawnMuzzleShockRing(origin, this.tmpDir, 0xe8f6ff, Math.max(0.9, b.baseRadius * 2.8));
    this.spawnSteamVent(origin, this.tmpDir);

    // 终点大量橘金热熔金属火星雨 + 尘雾 + 受控暖金/电浆点光
    this.spawnHitSparks(end, { x: -this.tmpDir.x, y: 0.45, z: -this.tmpDir.z }, 0xff9224, 28, 1.32);
    this.spawnSmokeBurst(end, 4, Math.max(0.55, b.baseRadius * 1.8));
    this.triggerDynamicLight(origin.x, origin.y, origin.z, colorHex, 7.5, duration * 0.7);
    this.triggerDynamicLight(end.x, end.y, end.z, 0xff9224, 9.5, duration * 0.85);
  }

  public updateChargeEffect(
    unitId: MatchSlot | MechaId,
    muzzlePos: ReadonlyVec3,
    targetPos: ReadonlyVec3,
    chargeRatio: number,
    colorHex: number,
    _showWarningLine = false,
  ): void {
    if (chargeRatio <= 0.01) {
      this.clearChargeEffect(unitId);
      return;
    }

    // 复刻参考片 00:17 单拳蓄满紫电 / 炽金 / 任意新机主题电弧冲拳：
    // 将旧版警示红/品红/旧青色映射到默认紫/金，其余新机专属色（如 0xff4422 / 0x00e5ff）透传直用
    const isLegacyAccent =
      colorHex === 0xff2244 ||
      colorHex === 0xff1e8e ||
      colorHex === 0x00f0ff ||
      colorHex === 0x00e8ff;
    const fistColor = isLegacyAccent
      ? unitId === 'valkyrie' || unitId === 'p1'
        ? this.fistVioletColor
        : this.fistGoldColor
      : this.tmpColor.setHex(colorHex);

    const cv = this.getOrCreateChargeVisual(unitId, fistColor.getHex());

    cv.active = true;
    cv.group.visible = true;
    cv.group.position.set(muzzlePos.x, muzzlePos.y, muzzlePos.z);
    cv.group.lookAt(targetPos.x, targetPos.y, targetPos.z);

    // 紧贴单拳挂点的紧致电浆尺寸，绝不膨胀挡住机身
    const ringScale = 0.36 + chargeRatio * 0.46;
    cv.group.scale.setScalar(ringScale);
    cv.ringMeshA.rotation.z = this.elapsedTime * 7.2;
    cv.ringMeshB.rotation.z = -this.elapsedTime * 9.5;
    cv.ringMat.uniforms.uTime.value = this.elapsedTime;
    cv.ringMat.uniforms.uCharge.value = chargeRatio;
    (cv.ringMat.uniforms.uColor.value as THREE.Color).copy(fistColor);

    // 单拳蓄能狂躁电弧火星（沿拳锋表面高频跳动迸射）
    const sparkInterval = 0.048 - chargeRatio * 0.022;
    if (this.elapsedTime - cv.lastSparkTime >= sparkInterval) {
      cv.lastSparkTime = this.elapsedTime;
      const arcCount = chargeRatio > 0.65 ? 2 : 1;
      for (let i = 0; i < arcCount; i++) {
        const theta = Math.random() * Math.PI * 2;
        const phi = Math.acos(2 * Math.random() - 1);
        const sinP = Math.sin(phi);
        const dx = sinP * Math.cos(theta);
        const dy = Math.cos(phi);
        const dz = sinP * Math.sin(theta);
        const spd = 2.6 + Math.random() * 4.8 * (0.6 + chargeRatio * 0.7);
        const rOff = 0.16 + Math.random() * 0.18;

        this.sparkPool.emit({
          px: muzzlePos.x + dx * rOff,
          py: Math.max(0.12, muzzlePos.y + dy * rOff),
          pz: muzzlePos.z + dz * rOff,
          vx: dx * spd,
          vy: dy * spd + 0.9,
          vz: dz * spd,
          maxAge: 0.10 + Math.random() * 0.11,
          scaleStart: 0.45 + chargeRatio * 0.45,
          scaleEnd: 0.05,
          gravity: 5.5,
          drag: 4.5,
          tintMix: 0.92, // 强电浆紫 / 炽金电弧火花
          color: fistColor,
        });
      }
    }

    // 独立 0.12s 点光节流，避免蓄力高频火星连带 30Hz 闪烁地面与白甲
    if (chargeRatio > 0.55 && this.elapsedTime - cv.lastLightTime >= 0.12) {
      cv.lastLightTime = this.elapsedTime;
      this.triggerDynamicLight(
        muzzlePos.x,
        muzzlePos.y,
        muzzlePos.z,
        fistColor.getHex(),
        3.8 + chargeRatio * 2.8,
        0.12,
      );
    }
  }

  public clearChargeEffect(unitId: MatchSlot | MechaId): void {
    const cv = this.chargeVisuals.get(String(unitId));
    if (!cv) return;
    cv.active = false;
    cv.group.visible = false;
    cv.ringMat.uniforms.uCharge.value = 0;
    cv.lastSparkTime = -1;
    cv.lastLightTime = -1;
  }

  public spawnEnergyWave(
    origin: ReadonlyVec3,
    direction: ReadonlyVec3,
    colorHex: number,
    width = 3.0,
    length = 1.5,
    speed = 26,
    duration = 0.52,
  ): void {
    const w = this.waves[this.waveCursor];
    this.waveCursor = (this.waveCursor + 1) % WAVE_CAPACITY;

    w.active = true;
    w.age = 0;
    w.duration = Math.max(0.1, duration);
    w.speed = speed;
    w.dir.set(direction.x, direction.y, direction.z);
    if (w.dir.lengthSq() < 1e-5) {
      w.dir.set(0, 0, 1);
    } else {
      w.dir.normalize();
    }

    // 偏冷白压缩空气拳压波（融入 35% 主题色，拒绝荧光塑料月牙）
    w.baseColor.setHex(colorHex).lerp(this.coldAirColor, 0.65);
    w.mat.color.copy(w.baseColor).multiplyScalar(1.42);
    w.mat.opacity = 0.78;

    w.mesh.visible = true;
    w.mesh.position.set(origin.x, origin.y, origin.z);
    w.mesh.quaternion.setFromUnitVectors(this.zAxis, w.dir);
    w.mesh.scale.set(width * 0.50, 1.0, length);

    this.spawnMuzzleShockRing(origin, w.dir, 0xe8f6ff, Math.max(1.0, width * 0.38));
    this.triggerDynamicLight(origin.x, origin.y, origin.z, colorHex, 7.5, 0.22);
  }

  /**
   * 橘金热熔金属火星雨（核心招牌 VFX — 复刻参考片 00:03 / 00:06 / 00:10 / 00:11 / 00:22！）
   * 无论逻辑层传入何种阵营色，拳脚硬撼/格挡/犁地均爆出炽亮白金芯+炽橘红尾的实拍钢花！
   */
  public spawnHitSparks(
    pos: ReadonlyVec3,
    normal: ReadonlyVec3,
    _colorHex: number,
    count = 24,
    intensity = 1.0,
  ): void {
    this.tmpDir.set(normal.x, normal.y, normal.z);
    if (this.tmpDir.lengthSq() < 1e-5) {
      this.tmpDir.set(0, 1, 0);
    } else {
      this.tmpDir.normalize();
    }

    // 强化重拳撞击火星的视觉密度与辨识度（不超池安全上限）
    const boostedCount = Math.min(26, Math.max(1, Math.round(count * 0.75)));
    const isGroundSkid = pos.y < 0.72;

    for (let i = 0; i < boostedCount; i++) {
      const isFastNeedle = i < boostedCount * 0.64;

      let vx: number;
      let vy: number;
      let vz: number;

      if (isGroundSkid) {
        // 双脚犁地 / 砸地火星：贴近湿润楼顶混凝土向后外侧低空高速喷射（复刻 00:10！）
        const speed = (isFastNeedle ? 9.5 + Math.random() * 14.5 : 4.5 + Math.random() * 7.5) * intensity;
        const spread = 0.85;
        vx = (this.tmpDir.x * 0.9 + (Math.random() - 0.5) * spread * 2.0) * speed;
        vy = (0.18 + Math.random() * 0.52) * speed * 0.62;
        vz = (this.tmpDir.z * 0.9 + (Math.random() - 0.5) * spread * 2.0) * speed;
      } else {
        // 空中拳锋硬撼 / 胸甲重击：360° 扇形高速迸溅 + 重力抛物线弹跳铁花雨（复刻 00:03/00:06/00:11/00:22！）
        const speed = (isFastNeedle ? 10.5 + Math.random() * 15.5 : 4.2 + Math.random() * 8.2) * intensity;
        const spread = isFastNeedle ? 1.05 : 1.18;
        vx = (this.tmpDir.x * 0.78 + (Math.random() - 0.5) * spread * 2.0) * speed;
        vy = (this.tmpDir.y * 0.65 + (Math.random() - 0.18) * 1.25) * speed * 0.75;
        vz = (this.tmpDir.z * 0.78 + (Math.random() - 0.5) * spread * 2.0) * speed;
      }

      this.sparkPool.emit({
        px: pos.x + (Math.random() - 0.5) * 0.16,
        py: Math.max(0.06, pos.y + (Math.random() - 0.5) * 0.16),
        pz: pos.z + (Math.random() - 0.5) * 0.16,
        vx,
        vy,
        vz,
        maxAge: isFastNeedle ? 0.20 + Math.random() * 0.24 : 0.36 + Math.random() * 0.34,
        scaleStart: (isFastNeedle ? 0.76 + Math.random() * 0.62 : 0.62 + Math.random() * 0.46) * Math.sqrt(intensity),
        scaleEnd: 0.08,
        gravity: isFastNeedle ? 16.8 : 20.5,
        drag: isFastNeedle ? 1.75 : 1.15,
        tintMix: 0.0, // 100% 实拍橘金热熔铁花
        color: this.moltenAmberColor,
      });
    }

    // v4.3 重击增强：intensity >= 1.3 时追加 10~14 粒超高速炽白金长火星针 (18~28 m/s) 穿透景深
    if (intensity >= 1.3) {
      const needleCount = 10 + Math.floor(Math.random() * 5);
      for (let i = 0; i < needleCount; i++) {
        const speed = 18.0 + Math.random() * 10.0;
        const spread = 1.08;
        const vx = (this.tmpDir.x * 0.82 + (Math.random() - 0.5) * spread * 2.0) * speed;
        const vy = (this.tmpDir.y * 0.65 + (Math.random() - 0.14) * 1.15) * speed * 0.72;
        const vz = (this.tmpDir.z * 0.82 + (Math.random() - 0.5) * spread * 2.0) * speed;

        this.sparkPool.emit({
          px: pos.x + (Math.random() - 0.5) * 0.14,
          py: Math.max(0.08, pos.y + (Math.random() - 0.5) * 0.14),
          pz: pos.z + (Math.random() - 0.5) * 0.14,
          vx,
          vy,
          vz,
          maxAge: 0.22 + Math.random() * 0.18,
          scaleStart: 0.94 + Math.random() * 0.56,
          scaleEnd: 0.10,
          gravity: 14.5,
          drag: 1.25,
          tintMix: 0.15,
          color: this.whiteColor,
        });
      }
    }

    // 重拳暴击瞬间顺手补一缕暖橘金动态点光，把双机胸甲与拳套的金属高光咬出来
    if (intensity >= 1.05) {
      this.triggerDynamicLight(pos.x, pos.y, pos.z, 0xff9224, 6.2 * Math.min(1.5, intensity), 0.14);
    }
  }

  /**
   * 冷雨雾水汽尘埃 & 重击爆炸浓烟（适配雨夜混凝土楼顶：参考片 00:01 / 00:10 / 00:13 / 00:19）
   */
  public spawnSmokeBurst(pos: ReadonlyVec3, count = 12, scale = 1.0): void {
    const n = Math.min(26, Math.max(2, count));
    const isHeavyAirExplosion = scale >= 1.22 && pos.y > 0.65;

    for (let i = 0; i < n; i++) {
      const ang = Math.random() * Math.PI * 2;
      const rad = (0.14 + Math.random() * 0.68) * scale;

      if (isHeavyAirExplosion && i < n * 0.62) {
        // 重击大爆炸核心：厚重暗灰/炭黑冲击烟（0.14s 余火迅速冷却）
        const spd = (1.5 + Math.random() * 4.4) * scale;
        const shade = 0.09 + Math.random() * 0.09;
        this.smokePool.emit({
          px: pos.x + Math.cos(ang) * rad,
          py: Math.max(0.16, pos.y + (Math.random() - 0.25) * 0.6 * scale),
          pz: pos.z + Math.sin(ang) * rad,
          vx: Math.cos(ang) * spd,
          vy: (1.0 + Math.random() * 3.0) * Math.max(0.65, scale),
          vz: Math.sin(ang) * spd,
          maxAge: 0.72 + Math.random() * 0.58,
          heatDuration: 0.14,
          maxAlpha: 0.30 + Math.random() * 0.12,
          scaleStart: (0.36 + Math.random() * 0.22) * scale,
          scaleEnd: (1.36 + Math.random() * 0.90) * scale,
          squashY: 0.90,
          buoyancy: 1.45 + Math.random() * 0.75,
          drag: 2.55 + Math.random() * 0.6,
          r: shade * 0.94,
          g: shade * 1.0,
          b: shade * 1.12,
          spinSpeed: 2.0,
        });
      } else {
        // 常规犁地滑行 / 砸地 / 落地气浪：通透冷白湿气雨雾与混凝土尘埃团（紧贴地面散开，不糊双机轮廓）
        const isGroundLevel = pos.y <= 0.72;
        const spd = (isGroundLevel ? 2.6 + Math.random() * 5.8 : 1.6 + Math.random() * 4.2) * scale;
        const mistLum = 0.56 + Math.random() * 0.22;
        this.smokePool.emit({
          px: pos.x + Math.cos(ang) * rad * (isGroundLevel ? 1.25 : 0.95),
          py: Math.max(0.12, pos.y + (isGroundLevel ? Math.random() * 0.24 : (Math.random() - 0.3) * 0.44) * scale),
          pz: pos.z + Math.sin(ang) * rad * (isGroundLevel ? 1.25 : 0.95),
          vx: Math.cos(ang) * spd,
          vy: (isGroundLevel ? 0.32 + Math.random() * 1.25 : 0.72 + Math.random() * 1.95) * Math.max(0.6, scale),
          vz: Math.sin(ang) * spd,
          maxAge: 0.24 + Math.random() * 0.20,
          heatDuration: 0.0, // 冷雨雾绝不冒火光
          maxAlpha: 0.18 + Math.random() * 0.10,
          scaleStart: (0.30 + Math.random() * 0.20) * scale,
          scaleEnd: (1.18 + Math.random() * 0.85) * scale,
          squashY: isGroundLevel ? 0.58 : 0.82, // 贴地气浪压扁收薄，保证拳脚剪影锐利穿透水雾
          buoyancy: isGroundLevel ? 0.55 + Math.random() * 0.45 : 1.1,
          drag: 3.1 + Math.random() * 0.75,
          r: mistLum * 0.88,
          g: mistLum * 0.95,
          b: mistLum * 1.06,
          spinSpeed: 2.6,
        });
      }
    }
  }

  /**
   * 高压冷白湿气水雾喷射 & 贴地双脚犁地火星摩擦（参考片 00:10 犁地滑行！）
   */
  public spawnSteamVent(pos: ReadonlyVec3, direction?: ReadonlyVec3): void {
    if (direction) {
      this.tmpDir.set(direction.x, direction.y, direction.z);
      if (this.tmpDir.lengthSq() > 1e-5) {
        this.tmpDir.normalize();
      } else {
        this.tmpDir.set(0, 1, 0);
      }
    } else {
      this.tmpDir.set(0, 1, 0);
    }

    const isGroundSkid = pos.y < 0.75;
    const n = isGroundSkid ? 6 : 5;
    for (let i = 0; i < n; i++) {
      const spd = 4.4 + Math.random() * 4.8;
      const jitter = 0.45;
      const vx = (this.tmpDir.x + (Math.random() - 0.5) * jitter) * spd;
      const vy = (this.tmpDir.y + (isGroundSkid ? 0.12 : -0.22) + Math.random() * 0.35) * spd * (isGroundSkid ? 0.55 : 1.0);
      const vz = (this.tmpDir.z + (Math.random() - 0.5) * jitter) * spd;
      const lum = 0.72 + Math.random() * 0.18;

      this.smokePool.emit({
        px: pos.x + (Math.random() - 0.5) * 0.22,
        py: Math.max(0.12, pos.y + (Math.random() - 0.3) * 0.14),
        pz: pos.z + (Math.random() - 0.5) * 0.22,
        vx,
        vy,
        vz,
        maxAge: 0.24 + Math.random() * 0.20,
        heatDuration: 0.0,
        maxAlpha: 0.18 + Math.random() * 0.10,
        scaleStart: 0.20 + Math.random() * 0.11,
        scaleEnd: 0.80 + Math.random() * 0.42,
        squashY: isGroundSkid ? 0.60 : 0.84,
        buoyancy: isGroundSkid ? 0.85 : 2.0,
        drag: 4.0,
        r: lum * 0.90,
        g: lum * 0.96,
        b: lum * 1.06,
        spinSpeed: 3.2,
      });
    }

    // 贴近楼顶地面喷射水汽时，同步从金属靴底摩擦迸出 4 粒细锐橘金犁地火星
    if (isGroundSkid) {
      for (let i = 0; i < 4; i++) {
        const spd = 7.5 + Math.random() * 9.0;
        this.sparkPool.emit({
          px: pos.x + (Math.random() - 0.5) * 0.28,
          py: 0.06 + Math.random() * 0.08,
          pz: pos.z + (Math.random() - 0.5) * 0.28,
          vx: (this.tmpDir.x + (Math.random() - 0.5) * 0.65) * spd,
          vy: 1.4 + Math.random() * 3.2,
          vz: (this.tmpDir.z + (Math.random() - 0.5) * 0.65) * spd,
          maxAge: 0.22 + Math.random() * 0.22,
          scaleStart: 0.68 + Math.random() * 0.38,
          scaleEnd: 0.06,
          gravity: 19.0,
          drag: 1.5,
          tintMix: 0.0,
          color: this.moltenAmberColor,
        });
      }
    }
  }

  public spawnMetalDebris(
    pos: ReadonlyVec3,
    normal: ReadonlyVec3,
    count = 12,
    colorHex = 0x485466,
  ): void {
    this.tmpDir.set(normal.x, normal.y, normal.z);
    if (this.tmpDir.lengthSq() < 1e-5) {
      this.tmpDir.set(0, 1, 0);
    } else {
      this.tmpDir.normalize();
    }

    const n = Math.min(36, Math.max(4, count));
    for (let i = 0; i < n; i++) {
      const speed = 6.5 + Math.random() * 9.0; // v4.3 凶狠初速 6.5 ~ 15.5 m/s
      const spread = 1.08;
      const vx = (this.tmpDir.x * 0.68 + (Math.random() - 0.5) * spread * 2) * speed;
      const vy = (Math.max(0.28, this.tmpDir.y) + 0.38 + Math.random() * 0.98) * speed * 0.68;
      const vz = (this.tmpDir.z * 0.68 + (Math.random() - 0.5) * spread * 2) * speed;

      // 混合锻钢碎甲片 + 湿灰混凝土碎块，强化停机坪破坏感
      const roll = Math.random();
      if (roll < 0.28) {
        this.tmpColor.setHex(colorHex).multiplyScalar(0.68);
      } else if (roll < 0.56) {
        this.tmpColor.copy(this.darkMetalColor);
      } else if (roll < 0.80) {
        this.tmpColor.copy(this.concreteGrayColor);
      } else if (roll < 0.92) {
        this.tmpColor.copy(this.concreteDarkColor);
      } else {
        this.tmpColor.copy(this.gunmetalColor);
      }

      const baseScale = 0.88 + Math.random() * 1.18;
      this.debrisPool.emit({
        px: pos.x + (Math.random() - 0.5) * 0.42,
        py: Math.max(0.20, pos.y + (Math.random() - 0.3) * 0.44),
        pz: pos.z + (Math.random() - 0.5) * 0.42,
        vx,
        vy,
        vz,
        maxAge: 2.4 + Math.random() * 1.2, // v4.3 甲板留存 2.4 ~ 3.6s
        sx: baseScale * (0.78 + Math.random() * 0.68),
        sy: baseScale * (0.78 + Math.random() * 0.62),
        sz: baseScale * (0.85 + Math.random() * 0.48),
        spinSpeed: 11.0 + Math.random() * 15.0,
        color: this.tmpColor,
      });
    }
  }

  public spawnMuzzleShockRing(
    pos: ReadonlyVec3,
    direction: ReadonlyVec3,
    colorHex: number,
    scale = 1.0,
  ): void {
    this.tmpColor.setHex(colorHex);
    this.muzzleRingPool.spawn(pos, direction, this.tmpColor, scale);
  }

  public spawnShieldBreak(pos: ReadonlyVec3, colorHex: number, count = 34): void {
    this.tmpColor.setHex(colorHex);
    const n = Math.min(44, Math.max(12, count));
    for (let i = 0; i < n; i++) {
      const theta = Math.random() * Math.PI * 2;
      const phi = Math.acos(2 * Math.random() - 1);
      const speed = 5.5 + Math.random() * 10.5;
      const sinP = Math.sin(phi);
      const dx = sinP * Math.cos(theta);
      const dy = Math.abs(Math.cos(phi)) * 0.8 + 0.2;
      const dz = sinP * Math.sin(theta);

      this.shardPool.emit({
        px: pos.x + dx * 0.75,
        py: Math.max(0.3, pos.y + dy * 0.75),
        pz: pos.z + dz * 0.75,
        vx: dx * speed,
        vy: dy * speed,
        vz: dz * speed,
        maxAge: 0.48 + Math.random() * 0.38,
        scaleStart: 0.82 + Math.random() * 0.74,
        scaleEnd: 0.1,
        gravity: 12.0,
        drag: 1.45,
        color: this.tmpColor,
        spinSpeed: 12.0,
      });
    }

    this.spawnHitSparks(pos, { x: 0, y: 1, z: 0 }, 0xff9224, 28, 1.25);
    this.spawnMetalDebris(pos, { x: 0, y: 1, z: 0 }, 10, colorHex);
    this.spawnSmokeBurst(pos, 7, 0.90);
    this.spawnSteamVent({ x: pos.x, y: pos.y + 0.4, z: pos.z }, { x: 0, y: 1, z: 0 });
    this.spawnShockwave(pos, 0xe6f4ff, 6.4, 0.36);
    this.triggerDynamicLight(pos.x, pos.y, pos.z, 0xff9a38, 10.5, 0.30);
  }

  public spawnExplosion(
    pos: ReadonlyVec3,
    colorHex: number,
    scale = 1.0,
    lightIntensity = 12.0,
  ): void {
    const clampedScale = Math.max(0.4, Math.min(2.2, scale));

    // 1. 重击冲击烟团 + 外围楼顶雨雾混凝土尘埃
    const smokeCount = Math.min(24, Math.max(6, Math.round(10 * clampedScale)));
    this.spawnSmokeBurst(pos, smokeCount, clampedScale);

    // 2. 实体受光金属碎甲残骸
    const debrisCount = Math.min(22, Math.max(6, Math.round(9 * clampedScale)));
    this.spawnMetalDebris(pos, { x: 0, y: 1, z: 0 }, debrisCount, colorHex);

    // 3. 紧致炽橘爆炸核（严控数量与线性上限，绝不泛白糊屏）
    this.tmpColor.setHex(colorHex).lerp(this.moltenAmberColor, 0.65);
    const blastCount = Math.min(4, Math.max(2, Math.round(2.8 * clampedScale)));
    for (let i = 0; i < blastCount; i++) {
      const ang = Math.random() * Math.PI * 2;
      const rad = Math.random() * 0.38 * clampedScale;
      const spd = (1.2 + Math.random() * 2.8) * clampedScale;
      this.blastPool.emit({
        px: pos.x + Math.cos(ang) * rad,
        py: Math.max(0.25, pos.y + (Math.random() - 0.3) * 0.42 * clampedScale),
        pz: pos.z + Math.sin(ang) * rad,
        vx: Math.cos(ang) * spd,
        vy: (0.85 + Math.random() * 2.4) * clampedScale,
        vz: Math.sin(ang) * spd,
        maxAge: 0.14 + Math.random() * 0.10,
        scaleStart: 0.34 * clampedScale,
        scaleEnd: (0.98 + Math.random() * 0.48) * clampedScale,
        gravity: -1.2,
        drag: 3.6,
        color: this.tmpColor,
        spinSpeed: 4.5,
      });
    }

    // 4. 高密度橘金金属火星雨 + 冷白超音速空气音爆环 + 受控动态暖金点光源
    this.spawnHitSparks(
      pos,
      { x: 0, y: 1, z: 0 },
      0xff9224,
      Math.round(30 * clampedScale),
      Math.min(1.5, clampedScale * 1.18),
    );
    this.spawnShockwave({ x: pos.x, y: 0.12, z: pos.z }, 0xe8f6ff, 5.4 * clampedScale, 0.34);
    if (pos.y < 3.6) {
      this.spawnFloorScorch(
        { x: pos.x, y: 0, z: pos.z },
        'crater',
        colorHex,
        Math.min(3.4, 1.85 * clampedScale),
        Math.random() * Math.PI * 2,
      );
    }
    this.triggerDynamicLight(pos.x, pos.y + 0.55, pos.z, 0xff9224, lightIntensity, 0.32);
  }

  public spawnShockwave(
    pos: ReadonlyVec3,
    colorHex: number,
    maxRadius = 6.0,
    duration = 0.36,
    tiltNormal?: ReadonlyVec3,
    realTime = false,
  ): void {
    const s = this.shockSlots[this.shockCursor];
    this.shockCursor = (this.shockCursor + 1) % SHOCKWAVE_CAPACITY;

    this.tmpColor.setHex(colorHex);
    s.active = true;
    s.realTime = realTime;
    s.age = 0;
    s.duration = Math.max(0.08, duration);
    s.maxRadius = maxRadius;
    s.pos.set(pos.x, Math.max(0.08, pos.y), pos.z);
    if (tiltNormal) {
      this.tmpDir.set(tiltNormal.x, tiltNormal.y, tiltNormal.z);
      if (this.tmpDir.lengthSq() > 1e-5) {
        this.tmpDir.normalize();
        s.quat.setFromUnitVectors(this.upAxis, this.tmpDir);
      } else {
        s.quat.identity();
      }
    } else {
      s.quat.identity();
    }
    s.r = this.tmpColor.r;
    s.g = this.tmpColor.g;
    s.b = this.tmpColor.b;
  }

  public spawnAfterimage(
    unitId: MatchSlot | MechaId,
    position: ReadonlyVec3,
    yaw: number,
    colorHex: number,
    isDashing = true,
  ): void {
    // 同席位/同机 >= 1.2m 间距兜底，杜绝冲刺/短距滑步在主角躯干原地堆叠重影（镜像战按席位独立统计）
    const last = this.getOrCreateAfterimagePos(unitId);
    if (last.valid) {
      const dx = position.x - last.x;
      const dy = position.y - last.y;
      const dz = position.z - last.z;
      if (dx * dx + dy * dy + dz * dz < 1.44) {
        return;
      }
    }
    last.valid = true;
    last.x = position.x;
    last.y = position.y;
    last.z = position.z;

    const s = this.afterimageSlots[this.afterimageCursor];
    this.afterimageCursor = (this.afterimageCursor + 1) % AFTERIMAGE_CAPACITY;
    // 克制冷银雾影质感，避免花哨荧光塑料残影
    this.tmpColor.setHex(colorHex).lerp(this.coldAirColor, 0.58);

    s.active = true;
    s.age = 0;
    // 缩短残影寿命约 38%，杜绝高速突进时 3~4 尊半透明分身堆叠造成角色重影模糊
    s.maxAge = isDashing ? 0.135 : 0.16;
    s.px = position.x;
    s.py = position.y;
    s.pz = position.z;
    s.yaw = yaw;
    s.pitch = isDashing ? 0.40 : 0.08;
    s.r = this.tmpColor.r;
    s.g = this.tmpColor.g;
    s.b = this.tmpColor.b;
  }

  public spawnParryBurst(pos: ReadonlyVec3, colorHex = 0xffd24c): void {
    // The stationary ring is oriented along the actual attack by BattleEngine.
    this.spawnHitSparks(pos, { x: 0, y: 1, z: 0 }, colorHex, 8, 0.46);
    this.spawnMetalDebris(pos, { x: 0, y: 1, z: 0 }, 3, 0x485466);
    this.triggerDynamicLight(pos.x, pos.y, pos.z, 0xffaa2b, 1.25, 0.08);
  }

  public spawnCoreShatter(pos: ReadonlyVec3, colorHex: number): void {
    this.spawnSmokeBurst(pos, 14, 1.32);
    this.spawnMetalDebris(pos, { x: 0, y: 1, z: 0 }, 16, colorHex);
    this.spawnSteamVent({ x: pos.x, y: pos.y + 0.5, z: pos.z }, { x: 0, y: 1, z: 0 });

    this.tmpColor.setHex(colorHex);
    for (let i = 0; i < 24; i++) {
      const theta = Math.random() * Math.PI * 2;
      const phi = Math.acos(2 * Math.random() - 1);
      const speed = 6.0 + Math.random() * 11.0;
      const sinP = Math.sin(phi);
      const dx = sinP * Math.cos(theta);
      const dy = Math.abs(Math.cos(phi)) * 0.8 + 0.2;
      const dz = sinP * Math.sin(theta);

      this.shardPool.emit({
        px: pos.x + dx * 0.72,
        py: Math.max(0.3, pos.y + dy * 0.72),
        pz: pos.z + dz * 0.72,
        vx: dx * speed,
        vy: dy * speed,
        vz: dz * speed,
        maxAge: 0.50 + Math.random() * 0.42,
        scaleStart: 0.82 + Math.random() * 0.75,
        scaleEnd: 0.1,
        gravity: 12.0,
        drag: 1.45,
        color: this.tmpColor,
        spinSpeed: 12.0,
      });
    }

    this.spawnHitSparks(pos, { x: 0, y: 1, z: 0 }, 0xff9224, 38, 1.45);
    this.spawnShockwave({ x: pos.x, y: 0.14, z: pos.z }, 0xe8f6ff, 9.0, 0.44);
    this.spawnFloorScorch({ x: pos.x, y: 0, z: pos.z }, 'crater', colorHex, 2.75, Math.random() * Math.PI * 2);
    this.triggerDynamicLight(pos.x, pos.y + 0.6, pos.z, 0xff9224, 12.5, 0.38);
  }

  public spawnUltBurst(_unitId: MatchSlot | MechaId, pos: ReadonlyVec3, colorHex: number): void {
    // 终极蓄能爆拳起手 / 砸地音爆：地面气浪、永久裂纹焦坑与贴近拳面的短火花
    this.spawnShockwave({ x: pos.x, y: 0.16, z: pos.z }, 0xeef8ff, 4.8, 0.38);
    this.spawnMuzzleShockRing({ x: pos.x, y: pos.y, z: pos.z }, { x: 0, y: 1, z: 0 }, colorHex, 0.65);
    this.spawnSmokeBurst({ x: pos.x, y: 0.22, z: pos.z }, 4, 0.65);
    this.spawnHitSparks({ x: pos.x, y: pos.y, z: pos.z }, { x: 0, y: 1, z: 0 }, 0xff9224, 7, 0.65);
    this.spawnFloorScorch({ x: pos.x, y: 0, z: pos.z }, 'crater', colorHex, 2.9, Math.random() * Math.PI * 2);
    this.triggerDynamicLight(pos.x, pos.y, pos.z, colorHex, 3.0, 0.18);
  }

  /**
   * v7.3 必杀定格阶段（ULTIMATE_FREEZE）分机体巨大背景主视觉图腾（直接复用既有 6 大对象池，零新增几何/材质）：
   * 全部使用 realTime=true，确保 slowMoScale=0.08 定格期间仍按真实演出时钟完整展开与收束。
   */
  public spawnUltChargeBackdrop(
    pos: ReadonlyVec3,
    yaw: number,
    mechaId: MechaId,
    accentHex: number,
    durationSec = 1.75,
  ): void {
    const dur = Math.max(1.5, Math.min(2.0, durationSec));
    const fx = Math.sin(yaw);
    const fz = Math.cos(yaw);
    const rx = fz;
    const rz = -fx;
    const chestY = pos.y + 2.15;
    const backX = pos.x - fx * 1.7;
    const backZ = pos.z - fz * 1.7;

    const def = MECHA_REGISTRY[mechaId];
    const backdropStyle: UltChargeBackdropStyle = def?.ultChargeBackdropStyle ?? 'generic_halo';
    const primaryHex = accentHex || def?.palette.fistGlow.activeHex || 0xb44cff;
    const secondaryHex = def?.palette.secondaryGlow.hex ?? 0x38bdf8;

    switch (backdropStyle) {
      case 'seraph_halo': {
        this.tmpVfxDir.set(fx, 0, fz);
        this.solarHaloPool.spawn({
          px: backX,
          py: pos.y + 2.85,
          pz: backZ,
          quat: this.computeForwardQuat(this.tmpVfxDir),
          radius: 2.55,
          colorHex: primaryHex,
          showEclipseDisc: false,
          duration: dur,
          realTime: true,
        });
        this.solarHaloPool.spawn({
          px: pos.x - fx * 1.95,
          py: pos.y + 2.85,
          pz: pos.z - fz * 1.95,
          quat: this.computeForwardQuat(this.tmpVfxDir, 0.35),
          radius: 1.7,
          colorHex: secondaryHex,
          showEclipseDisc: false,
          duration: dur * 0.94,
          delay: 0.06,
          realTime: true,
        });
        const wingArcs: readonly [number, number, number, number, number, number, number][] = [
          [-0.95, 0.35, 1.35, -2.85, 1.55, 1.85, secondaryHex],
          [0.95, 0.35, 1.35, 2.85, 1.55, 1.85, secondaryHex],
          [-0.65, 1.15, 1.55, -2.35, -0.35, 1.75, primaryHex],
          [0.65, 1.15, 1.55, 2.35, -0.35, 1.75, primaryHex],
          [-1.35, 1.65, 1.65, 1.35, 1.85, 1.72, secondaryHex],
          [-1.95, 0.05, 1.58, 1.95, 0.45, 1.68, primaryHex],
        ];
        for (let i = 0; i < wingArcs.length; i++) {
          const [sr, syOff, sb, er, eyOff, eb, arcColor] = wingArcs[i];
          this.lightningPool.spawn({
            sx: pos.x - fx * sb + rx * sr,
            sy: chestY + syOff,
            sz: pos.z - fz * sb + rz * sr,
            ex: pos.x - fx * eb + rx * er,
            ey: chestY + eyOff,
            ez: pos.z - fz * eb + rz * er,
            colorHex: arcColor,
            segments: 8,
            forkCount: 2,
            width: 0.13,
            jitter: 0.42,
            duration: dur * 0.95,
            delay: i * 0.03,
            realTime: true,
          });
        }
        break;
      }

      case 'solar_eclipse': {
        this.tmpVfxDir.set(fx, 0, fz);
        this.solarHaloPool.spawn({
          px: pos.x - fx * 1.85,
          py: pos.y + 3.0,
          pz: pos.z - fz * 1.85,
          quat: this.computeForwardQuat(this.tmpVfxDir),
          radius: 2.6,
          colorHex: primaryHex,
          showEclipseDisc: true,
          duration: dur,
          realTime: true,
        });
        const verticalEclipseQuat = this.computeForwardQuat(this.tmpVfxDir, 0, Math.PI * 0.5);
        this.crescentPool.spawn({
          px: pos.x - fx * 1.45,
          py: pos.y + 2.95,
          pz: pos.z - fz * 1.45,
          quat: verticalEclipseQuat,
          radius: 2.75,
          width: 0.68,
          arcSweepRad: THREE.MathUtils.degToRad(245),
          colorHex: primaryHex,
          duration: dur * 0.96,
          baseSpin: 0.28,
          spinSpeed: 1.5,
          realTime: true,
        });
        this.crescentPool.spawn({
          px: pos.x - fx * 1.6,
          py: pos.y + 3.0,
          pz: pos.z - fz * 1.6,
          quat: verticalEclipseQuat,
          radius: 2.15,
          width: 0.48,
          arcSweepRad: THREE.MathUtils.degToRad(195),
          colorHex: primaryHex,
          duration: dur * 0.9,
          baseSpin: -2.1,
          spinSpeed: -1.9,
          delay: 0.06,
          realTime: true,
        });
        break;
      }

      case 'magma_spires': {
        this.tmpVfxDir.set(0, 1, 0);
        this.solarHaloPool.spawn({
          px: pos.x - fx * 0.65,
          py: 0.16,
          pz: pos.z - fz * 0.65,
          quat: this.computeForwardQuat(this.tmpVfxDir),
          radius: 3.4,
          colorHex: primaryHex,
          showEclipseDisc: false,
          duration: dur,
          realTime: true,
        });
        const spikeCount = 7;
        for (let i = 0; i < spikeCount; i++) {
          const frac = i / (spikeCount - 1) - 0.5;
          const ang = yaw + Math.PI + frac * THREE.MathUtils.degToRad(230);
          const dist = 2.25 + (i % 2) * 0.52;
          const centerBias = 1.0 - Math.abs(frac) * 0.55;
          this.craterSpikePool.spawn({
            px: pos.x + Math.sin(ang) * dist,
            pz: pos.z + Math.cos(ang) * dist,
            radiusXZ: 0.52 + centerBias * 0.24,
            height: 0.44 + centerBias * 0.86,
            tiltAngle: 0.26 + (i % 3) * 0.08,
            yaw: ang,
            colorHex: primaryHex,
            duration: dur,
            delay: Math.abs(frac) * 0.14,
            realTime: true,
          });
        }
        this.spawnShockwave(
          { x: pos.x - fx * 0.55, y: 0.18, z: pos.z - fz * 0.55 },
          primaryHex,
          7.6,
          0.36,
          undefined,
          true,
        );
        break;
      }

      case 'phantom_echoes': {
        const echoColor = primaryHex;
        const centerLineColor = echoColor === 0x00e5ff ? 0x7ef9ff : secondaryHex;
        for (let i = 0; i < 5; i++) {
          this.diamondEchoPool.spawn({
            px: pos.x,
            py: Math.max(0, pos.y),
            pz: pos.z,
            yaw,
            colorHex: echoColor,
            scale: 0.98,
            duration: dur,
            delay: i * 0.03,
            orbitCenterX: pos.x,
            orbitCenterZ: pos.z,
            orbitRadius: 2.35,
            orbitAngle: yaw + Math.PI + (i / 5) * Math.PI * 2,
            orbitSpeed: 1.55,
            realTime: true,
          });
        }
        this.tmpVfxDir.set(rx, 0, rz).normalize();
        this.riftLinePool.spawn({
          px: backX,
          py: chestY + 0.15,
          pz: backZ,
          quat: this.computeNeedleQuat(this.tmpVfxDir, 0.68),
          length: 6.8,
          aspect: 34,
          colorHex: echoColor,
          glintSize: 0.6,
          duration: dur,
          realTime: true,
        });
        this.riftLinePool.spawn({
          px: backX,
          py: chestY + 0.15,
          pz: backZ,
          quat: this.computeNeedleQuat(this.tmpVfxDir, -0.68),
          length: 6.8,
          aspect: 34,
          colorHex: echoColor,
          glintSize: 0.6,
          duration: dur,
          delay: 0.03,
          realTime: true,
        });
        this.riftLinePool.spawn({
          px: pos.x - fx * 1.85,
          py: chestY + 0.42,
          pz: pos.z - fz * 1.85,
          quat: this.computeNeedleQuat(this.tmpVfxDir, 0),
          length: 7.4,
          aspect: 42,
          colorHex: centerLineColor,
          duration: dur * 0.92,
          delay: 0.06,
          realTime: true,
        });
        break;
      }

      case 'jade_nimbus': {
        // 5号机 翠玉行者：双层祥云青铜玉环 + 擎天立柱竖光环 + 翠玉电弧
        this.tmpVfxDir.set(fx, 0, fz);
        this.solarHaloPool.spawn({
          px: backX,
          py: chestY + 0.35,
          pz: backZ,
          quat: this.computeForwardQuat(this.tmpVfxDir),
          radius: 3.35,
          colorHex: primaryHex,
          showEclipseDisc: false,
          duration: dur,
          realTime: true,
        });
        this.solarHaloPool.spawn({
          px: pos.x - fx * 1.1,
          py: chestY + 0.35,
          pz: pos.z - fz * 1.1,
          quat: this.computeForwardQuat(this.tmpVfxDir),
          radius: 2.05,
          colorHex: 0xffd666,
          showEclipseDisc: false,
          duration: dur * 0.96,
          delay: 0.04,
          realTime: true,
        });
        // 垂直向上通天金箍气柱锥环
        this.tmpVfxDir.set(0, 1, 0);
        this.shockConePool.spawn({
          px: pos.x,
          py: 0.15,
          pz: pos.z,
          quat: this.computeForwardQuat(this.tmpVfxDir),
          mode: 'rings_only',
          length: 6.2,
          radius: 2.45,
          colorHex: primaryHex,
          duration: dur,
          showRings: true,
        });
        this.spawnFloorScorch({ x: pos.x, y: 0, z: pos.z }, 'crater', primaryHex, 2.8, yaw);
        break;
      }

      case 'glacial_sigil': {
        // 6号机 霜穹枪骑：六芒冰晶法阵 + 6 根外围极冻棱晶尖刺
        this.tmpVfxDir.set(rx, 0, rz).normalize();
        for (let i = 0; i < 3; i++) {
          const roll = (i / 3) * Math.PI;
          this.riftLinePool.spawn({
            px: backX,
            py: chestY + 0.25,
            pz: backZ,
            quat: this.computeNeedleQuat(this.tmpVfxDir, roll),
            length: 7.4,
            aspect: 36,
            colorHex: i === 0 ? 0xd8f3ff : primaryHex,
            glintSize: 0.75,
            duration: dur,
            delay: i * 0.03,
            realTime: true,
          });
        }
        this.tmpVfxDir.set(fx, 0, fz);
        this.solarHaloPool.spawn({
          px: backX,
          py: chestY + 0.25,
          pz: backZ,
          quat: this.computeForwardQuat(this.tmpVfxDir),
          radius: 2.75,
          colorHex: primaryHex,
          showEclipseDisc: false,
          duration: dur,
          realTime: true,
        });
        for (let i = 0; i < 6; i++) {
          const a = (i / 6) * Math.PI * 2 + yaw;
          this.craterSpikePool.spawn({
            px: pos.x + Math.sin(a) * 2.4,
            pz: pos.z + Math.cos(a) * 2.4,
            radiusXZ: 0.34,
            height: 1.55 + (i % 2) * 0.55,
            tiltAngle: THREE.MathUtils.degToRad(16),
            yaw: a,
            colorHex: primaryHex,
            duration: dur,
            delay: i * 0.025,
          });
        }
        break;
      }

      case 'blood_moon': {
        // 7号机 绯冥魔镰：巨大黑核绯红血月日蚀 + 4 道斜切荆棘裂线
        this.tmpVfxDir.set(fx, 0, fz);
        this.solarHaloPool.spawn({
          px: backX,
          py: chestY + 0.52,
          pz: backZ,
          quat: this.computeForwardQuat(this.tmpVfxDir),
          radius: 3.55,
          colorHex: primaryHex,
          showEclipseDisc: true,
          duration: dur,
          realTime: true,
        });
        this.tmpVfxDir.set(rx, 0, rz).normalize();
        const slashRolls = [0.48, -0.48, 1.08, -1.08];
        for (let i = 0; i < slashRolls.length; i++) {
          this.riftLinePool.spawn({
            px: backX,
            py: chestY + 0.42 + (i % 2 === 0 ? 0.25 : -0.25),
            pz: backZ,
            quat: this.computeNeedleQuat(this.tmpVfxDir, slashRolls[i]),
            length: 7.8,
            aspect: 34,
            colorHex: i < 2 ? primaryHex : 0xff9ec7,
            glintSize: 0.65,
            duration: dur,
            delay: i * 0.03,
            realTime: true,
          });
        }
        break;
      }

      case 'thunder_wheel': {
        // 8号机 雷狱金刚：五芒落雷柱牢笼 + 高压雷环
        this.tmpVfxDir.set(fx, 0, fz);
        this.solarHaloPool.spawn({
          px: backX,
          py: chestY + 0.32,
          pz: backZ,
          quat: this.computeForwardQuat(this.tmpVfxDir),
          radius: 3.25,
          colorHex: primaryHex,
          showEclipseDisc: false,
          duration: dur,
          realTime: true,
        });
        for (let i = 0; i < 5; i++) {
          const a = (i / 5) * Math.PI * 2 + yaw;
          const bx = pos.x + Math.sin(a) * 2.65;
          const bz = pos.z + Math.cos(a) * 2.65;
          this.lightningPool.spawn({
            sx: bx,
            sy: 9.2,
            sz: bz,
            ex: bx,
            ey: 0.15,
            ez: bz,
            colorHex: i % 2 === 0 ? primaryHex : 0xfff066,
            segments: 9,
            forkCount: 2,
            width: 0.16,
            jitter: 0.55,
            duration: Math.min(0.65, dur * 0.55),
          });
        }
        this.spawnShockwave({ x: pos.x, y: 0.18, z: pos.z }, primaryHex, 5.4, 0.45);
        break;
      }

      case 'generic_halo':
      default: {
        this.tmpVfxDir.set(fx, 0, fz);
        this.solarHaloPool.spawn({
          px: backX,
          py: chestY + 0.15,
          pz: backZ,
          quat: this.computeForwardQuat(this.tmpVfxDir),
          radius: 2.95,
          colorHex: accentHex,
          showEclipseDisc: false,
          duration: dur,
          realTime: true,
        });
        break;
      }
    }
  }

  /** v4.3 雷电将军级深黑虚空芯 + 紫/金电弧锯齿裂边空间斜斩裂隙 */
  public spawnUltSlashRift(
    origin: ReadonlyVec3,
    target: ReadonlyVec3,
    colorHex: number,
    scale = 1.0,
  ): void {
    this.riftSlashPool.spawn(origin, target, colorHex, scale);

    // 沿裂隙劈落平面同步迸射电浆火花与空气音爆环，并砸出目标脚下永久焦坑
    const midX = THREE.MathUtils.lerp(origin.x, target.x, 0.60);
    const midY = Math.max(1.4, THREE.MathUtils.lerp(origin.y, target.y, 0.60));
    const midZ = THREE.MathUtils.lerp(origin.z, target.z, 0.60);
    const dx = target.x - origin.x;
    const dy = target.y - origin.y;
    const dz = target.z - origin.z;

    this.tmpColor.setHex(colorHex);
    for (let i = 0; i < 16; i++) {
      const spd = 12.0 + Math.random() * 16.0;
      this.sparkPool.emit({
        px: midX + (Math.random() - 0.5) * 1.4,
        py: Math.max(0.2, midY + (Math.random() - 0.5) * 1.1),
        pz: midZ + (Math.random() - 0.5) * 1.4,
        vx: (Math.random() - 0.5) * spd * 1.6,
        vy: (Math.random() - 0.25) * spd,
        vz: (Math.random() - 0.5) * spd * 1.6,
        maxAge: 0.24 + Math.random() * 0.22,
        scaleStart: 0.85 + Math.random() * 0.55,
        scaleEnd: 0.08,
        gravity: 13.5,
        drag: 1.5,
        tintMix: i % 2 === 0 ? 0.85 : 0.0,
        color: this.tmpColor,
      });
    }

    this.spawnMuzzleShockRing(
      { x: midX, y: midY, z: midZ },
      { x: dx, y: dy, z: dz },
      colorHex,
      Math.max(1.4, 1.8 * scale),
    );
    this.spawnFloorScorch(
      { x: target.x, y: 0, z: target.z },
      'crater',
      colorHex,
      Math.min(3.6, 2.8 * scale),
      Math.atan2(dx, dz),
    );
    this.triggerDynamicLight(midX, midY, midZ, colorHex, 11.5, 0.30);
  }

  /** v4.3 停机坪整局留存焦坑裂纹 / 犁地熔融拖痕贴花（r <= 16.2m 安全夹紧，< 1m 防叠黑） */
  public spawnFloorScorch(
    pos: ReadonlyVec3,
    kind: 'crater' | 'skid',
    colorHex: number,
    radius = 2.6,
    yaw = 0,
  ): void {
    this.tmpColor.setHex(colorHex);
    this.floorScorchPool.spawn(pos, kind, this.tmpColor, radius, yaw);
  }

  /** 构造局部 +Z 对齐 direction 的正交基四元数（零 GC，可选叠加 pitch/roll） */
  private computeForwardQuat(
    dir: THREE.Vector3,
    rollRad = 0,
    pitchRad = 0,
  ): THREE.Quaternion {
    this.tmpVfxRight.crossVectors(this.upAxis, dir);
    if (this.tmpVfxRight.lengthSq() < 1e-5) {
      this.tmpVfxRight.set(1, 0, 0);
    } else {
      this.tmpVfxRight.normalize();
    }
    this.tmpVfxOrthoUp.crossVectors(dir, this.tmpVfxRight).normalize();
    this.tmpVfxRotMat.makeBasis(this.tmpVfxRight, this.tmpVfxOrthoUp, dir);
    this.tmpVfxQuat.setFromRotationMatrix(this.tmpVfxRotMat);
    if (pitchRad !== 0) {
      this.tmpVfxPitch.setFromAxisAngle(this.xAxis, pitchRad);
      this.tmpVfxQuat.multiply(this.tmpVfxPitch);
    }
    if (rollRad !== 0) {
      this.tmpVfxRoll.setFromAxisAngle(this.zAxis, rollRad);
      this.tmpVfxQuat.multiply(this.tmpVfxRoll);
    }
    return this.tmpVfxQuat;
  }

  /** 构造局部 +X 沿 needleDir 延伸的裂线四元数（零 GC，可选绕局部 +X 轴自旋以保持竖直方向不偏） */
  private computeNeedleQuat(
    dir: THREE.Vector3,
    rollAngle = 0,
    spinAroundAxis = false,
  ): THREE.Quaternion {
    this.tmpVfxQuat.setFromUnitVectors(this.xAxis, dir);
    if (rollAngle !== 0) {
      this.tmpVfxRoll.setFromAxisAngle(spinAroundAxis ? this.xAxis : this.zAxis, rollAngle);
      this.tmpVfxQuat.multiply(this.tmpVfxRoll);
    }
    return this.tmpVfxQuat;
  }

  /**
   * v5.5 结构化 3D 几何特效总调度（覆盖全部 33 种 VfxPresetId，零改色克隆、零巨型泛白球、零 GC）
   */
  public spawnSkillVfx(
    preset: VfxPresetId,
    origin: ReadonlyVec3,
    direction: ReadonlyVec3,
    targetPos: ReadonlyVec3,
    colorHex: number,
    scale = 1.0,
    _casterId?: MechaId,
  ): void {
    const s = Math.max(0.45, Math.min(1.65, scale));

    // 归一化前向向量（退化时用 targetPos - origin，再退化回 +Z）
    this.tmpVfxDir.set(direction.x, direction.y, direction.z);
    if (this.tmpVfxDir.lengthSq() < 1e-5) {
      this.tmpVfxDir.set(targetPos.x - origin.x, targetPos.y - origin.y, targetPos.z - origin.z);
    }
    if (this.tmpVfxDir.lengthSq() < 1e-5) {
      this.tmpVfxDir.set(0, 0, 1);
    } else {
      this.tmpVfxDir.normalize();
    }

    const yaw = Math.atan2(this.tmpVfxDir.x, this.tmpVfxDir.z);
    const fx = this.tmpVfxDir.x;
    const fy = this.tmpVfxDir.y;
    const fz = this.tmpVfxDir.z;
    const rx = Math.cos(yaw);
    const rz = -Math.sin(yaw);
    const atkY = Math.max(0.95, targetPos.y > 0.2 ? targetPos.y : origin.y);
    const midX = THREE.MathUtils.lerp(origin.x, targetPos.x, 0.52);
    const midZ = THREE.MathUtils.lerp(origin.z, targetPos.z, 0.52);
    const tx = targetPos.x;
    const tz = targetPos.z;

    switch (preset) {
      // ======================================================================
      // VALKYRIE (8 presets: 槽纹音爆锥 + 锯齿闪电 + 六边蜂巢Aegis穹顶)
      // ======================================================================
      case 'jab_sparks': {
        this.shockConePool.spawn({
          px: origin.x + fx * 0.25, py: origin.y, pz: origin.z + fz * 0.25,
          quat: this.computeForwardQuat(this.tmpVfxDir),
          mode: 'fluted', length: 1.85 * s, radius: 0.42 * s,
          colorHex, duration: 0.17, showRings: false,
        });
        for (let i = 0; i < 2; i++) {
          const side = i === 0 ? 0.28 : -0.28;
          this.lightningPool.spawn({
            sx: origin.x, sy: origin.y + side * 0.4, sz: origin.z,
            ex: tx + rx * side * s, ey: atkY + (i === 0 ? 0.35 : -0.28) * s, ez: tz + rz * side * s,
            colorHex, segments: 6, forkCount: 1, width: 0.08 * s, jitter: 0.24 * s, duration: 0.18,
          });
        }
        this.spawnMuzzleShockRing(origin, this.tmpVfxDir, colorHex, 0.55 * s);
        this.spawnHitSparks(targetPos, { x: -fx, y: 0.35, z: -fz }, colorHex, 10, 0.78 * s);
        break;
      }

      case 'hook_sparks': {
        this.crescentPool.spawn({
          px: midX, py: atkY, pz: midZ,
          quat: this.computeForwardQuat(this.tmpVfxDir, 0.28),
          radius: 1.95 * s, width: 0.56 * s,
          arcSweepRad: THREE.MathUtils.degToRad(115),
          colorHex, duration: 0.24, spinSpeed: 1.6,
        });
        for (let i = 0; i < 2; i++) {
          const ang = -0.75 + i * 1.5;
          this.lightningPool.spawn({
            sx: midX + Math.sin(yaw + ang * 0.7) * 1.5 * s,
            sy: atkY + (i === 0 ? 0.32 : -0.28) * s,
            sz: midZ + Math.cos(yaw + ang * 0.7) * 1.5 * s,
            ex: midX + Math.sin(yaw - ang * 0.6) * 1.85 * s,
            ey: atkY + (i === 0 ? -0.2 : 0.38) * s,
            ez: midZ + Math.cos(yaw - ang * 0.6) * 1.85 * s,
            colorHex, segments: 7, forkCount: 1, width: 0.095 * s, jitter: 0.32 * s, duration: 0.22,
          });
        }
        this.spawnHitSparks(targetPos, { x: rx, y: 0.3, z: rz }, colorHex, 14, 0.92 * s);
        break;
      }

      case 'uppercut_launch': {
        this.tmpVfxDir.set(0, 1, 0);
        this.shockConePool.spawn({
          px: tx, py: 0.55, pz: tz,
          quat: this.computeForwardQuat(this.tmpVfxDir),
          mode: 'rings_only', length: 4.4 * s, radius: 1.65 * s,
          colorHex, duration: 0.34, showRings: true,
        });
        this.tmpVfxDir.set(Math.sin(yaw), 0.15, Math.cos(yaw)).normalize();
        this.crescentPool.spawn({
          px: tx, py: 1.85, pz: tz,
          quat: this.computeForwardQuat(this.tmpVfxDir, Math.PI * 0.5),
          radius: 2.35 * s, width: 0.62 * s,
          arcSweepRad: THREE.MathUtils.degToRad(105),
          colorHex, duration: 0.28, spinSpeed: 2.2,
        });
        for (let i = 0; i < 3; i++) {
          const a = yaw + (i - 1) * 1.95;
          const off = 0.72 * s;
          this.lightningPool.spawn({
            sx: tx + Math.sin(a) * off, sy: 0.05, sz: tz + Math.cos(a) * off,
            ex: tx + Math.sin(a + 0.4) * (off * 1.35), ey: (5.2 + i * 0.45) * s, ez: tz + Math.cos(a + 0.4) * (off * 1.35),
            colorHex, segments: 8, forkCount: 2, width: 0.11 * s, jitter: 0.40 * s, duration: 0.28, delay: i * 0.025,
          });
        }
        this.spawnSmokeBurst({ x: tx, y: 0.22, z: tz }, 4, 0.72 * s);
        this.spawnHitSparks(targetPos, { x: 0, y: 1, z: 0 }, colorHex, 16, 1.05 * s);
        break;
      }

      case 'dash_fist': {
        this.shockConePool.spawn({
          px: origin.x - fx * 0.35, py: origin.y, pz: origin.z - fz * 0.35,
          quat: this.computeForwardQuat(this.tmpVfxDir),
          mode: 'fluted', length: 3.6 * s, radius: 0.78 * s,
          colorHex, duration: 0.24, showRings: true,
        });
        this.riftLinePool.spawn({
          px: midX + fx * 0.5, py: atkY, pz: midZ + fz * 0.5,
          quat: this.computeNeedleQuat(this.tmpVfxDir, 0),
          length: 3.2 * s, aspect: 32, colorHex, duration: 0.22,
        });
        this.spawnMuzzleShockRing(origin, this.tmpVfxDir, colorHex, 1.05 * s);
        break;
      }

      case 'guard_deflect': {
        this.barrierPool.spawn({
          px: origin.x + fx * 0.92, py: Math.max(1.25, origin.y), pz: origin.z + fz * 0.92,
          quat: this.computeForwardQuat(this.tmpVfxDir),
          mode: 'hex_dome', scale: 2.15 * s, colorHex, duration: 0.38,
        });
        this.spawnHitSparks(
          { x: origin.x + fx * 1.4, y: Math.max(1.4, origin.y), z: origin.z + fz * 1.4 },
          { x: fx, y: 0.25, z: fz }, colorHex, 8, 0.58 * s,
        );
        break;
      }

      case 'spin_kick_ring': {
        this.crescentPool.spawn({
          px: origin.x, py: Math.max(1.25, origin.y), pz: origin.z,
          quat: this.computeForwardQuat(this.tmpVfxDir, 0.21, 0.08),
          radius: 2.85 * s, width: 0.62 * s,
          arcSweepRad: THREE.MathUtils.degToRad(340),
          colorHex, duration: 0.34, spinSpeed: 6.5,
        });
        this.tmpVfxDir.set(0, 1, 0);
        this.shockConePool.spawn({
          px: origin.x, py: Math.max(0.85, origin.y - 0.35), pz: origin.z,
          quat: this.computeForwardQuat(this.tmpVfxDir),
          mode: 'rings_only', length: 1.5 * s, radius: 2.35 * s,
          colorHex, duration: 0.28, showRings: true,
        });
        this.lightningPool.spawn({
          sx: origin.x + rx * 2.4 * s, sy: Math.max(1.0, origin.y), sz: origin.z + rz * 2.4 * s,
          ex: origin.x - rx * 2.4 * s, ey: Math.max(1.5, origin.y + 0.6), ez: origin.z - rz * 2.4 * s,
          colorHex, segments: 7, forkCount: 1, width: 0.10 * s, jitter: 0.48 * s, duration: 0.24,
        });
        this.spawnHitSparks(targetPos, { x: rx, y: 0.2, z: rz }, colorHex, 12, 0.90 * s);
        break;
      }

      case 'aerial_slam_crater': {
        for (let i = 0; i < 5; i++) {
          const ang = (i / 5) * Math.PI * 2 + yaw;
          const r = (1.1 + (i % 2) * 0.65) * s;
          this.lightningPool.spawn({
            sx: tx + Math.sin(ang) * r * 1.35, sy: 9.2 * s, sz: tz + Math.cos(ang) * r * 1.35,
            ex: tx + Math.sin(ang) * r * 0.55, ey: 0.04, ez: tz + Math.cos(ang) * r * 0.55,
            colorHex, segments: 9, forkCount: 2, width: 0.15 * s, jitter: 0.62 * s, duration: 0.32, delay: i * 0.025,
          });
        }
        this.spawnShockwave({ x: tx, y: 0.12, z: tz }, colorHex, 5.2 * s, 0.38);
        this.spawnFloorScorch({ x: tx, y: 0, z: tz }, 'crater', colorHex, Math.min(3.5, 2.9 * s), yaw);
        this.spawnMetalDebris({ x: tx, y: 0.25, z: tz }, { x: 0, y: 1, z: 0 }, 9, colorHex);
        this.spawnSmokeBurst({ x: tx, y: 0.22, z: tz }, 7, 0.95 * s);
        this.triggerDynamicLight(tx, 1.2, tz, colorHex, 8.0, 0.24);
        break;
      }

      case 'ult_plasma_rift': {
        // 8.5m 槽纹电浆长矛隧道 + 双重 X 裂线 + 6 道天降闪电
        this.shockConePool.spawn({
          px: origin.x - fx * 0.8, py: Math.max(1.5, origin.y), pz: origin.z - fz * 0.8,
          quat: this.computeForwardQuat(this.tmpVfxDir),
          mode: 'fluted', length: 8.5 * s, radius: 1.55 * s,
          colorHex, duration: 0.48, expandRate: 0.45, showRings: true,
        });
        this.riftLinePool.spawn({
          px: midX + fx * 0.6, py: Math.max(1.75, atkY), pz: midZ + fz * 0.6,
          quat: this.computeForwardQuat(this.tmpVfxDir, 0.56),
          length: 7.6 * s, aspect: 34, colorHex, duration: 0.52,
        });
        this.riftLinePool.spawn({
          px: midX + fx * 0.6, py: Math.max(1.75, atkY), pz: midZ + fz * 0.6,
          quat: this.computeForwardQuat(this.tmpVfxDir, -0.56),
          length: 7.6 * s, aspect: 34, colorHex, duration: 0.52, delay: 0.03,
        });
        for (let i = 0; i < 6; i++) {
          const ang = (i / 6) * Math.PI * 2 + yaw * 0.5;
          const r = 1.65 * s;
          this.lightningPool.spawn({
            sx: tx + Math.sin(ang) * r * 1.6, sy: 10.2 * s, sz: tz + Math.cos(ang) * r * 1.6,
            ex: tx + Math.sin(ang) * r * 0.6, ey: 0.04, ez: tz + Math.cos(ang) * r * 0.6,
            colorHex, segments: 10, forkCount: 2, width: 0.16 * s, jitter: 0.72 * s, duration: 0.36, delay: i * 0.03,
          });
        }
        this.spawnShockwave({ x: tx, y: 0.14, z: tz }, colorHex, 7.2 * s, 0.44);
        this.spawnFloorScorch({ x: tx, y: 0, z: tz }, 'crater', colorHex, Math.min(3.8, 3.3 * s), yaw);
        this.spawnMetalDebris({ x: tx, y: 0.35, z: tz }, { x: 0, y: 1, z: 0 }, 12, colorHex);
        this.spawnHitSparks(targetPos, { x: -fx, y: 0.4, z: -fz }, colorHex, 20, 1.2 * s);
        this.triggerDynamicLight(tx, 1.8, tz, colorHex, 10.0, 0.30);
        break;
      }

      // ======================================================================
      // RONIN (8 presets: 四角拔刀寒星 + 极薄月牙刀弧 + 漆黑断界日蚀)
      // ======================================================================
      case 'katana_glint_draw': {
        this.riftLinePool.spawn({
          px: origin.x + fx * 0.52, py: atkY, pz: origin.z + fz * 0.52,
          quat: this.computeForwardQuat(this.tmpVfxDir, 0),
          length: 2.35 * s, aspect: 34, colorHex, duration: 0.22,
          glintSize: Math.min(0.74, 0.72 * s),
        });
        this.riftLinePool.spawn({
          px: origin.x + fx * 0.52, py: atkY, pz: origin.z + fz * 0.52,
          quat: this.computeForwardQuat(this.tmpVfxDir, Math.PI * 0.5),
          length: 1.95 * s, aspect: 34, colorHex, duration: 0.22,
        });
        this.crescentPool.spawn({
          px: midX, py: atkY, pz: midZ,
          quat: this.computeForwardQuat(this.tmpVfxDir, -0.35),
          radius: 1.75 * s, width: 0.40 * s,
          arcSweepRad: THREE.MathUtils.degToRad(70),
          colorHex, duration: 0.20, spinSpeed: -2.4,
        });
        this.spawnHitSparks(targetPos, { x: rx, y: 0.25, z: rz }, colorHex, 10, 0.72 * s);
        break;
      }

      case 'katana_arc_h': {
        this.crescentPool.spawn({
          px: origin.x, py: atkY, pz: origin.z,
          quat: this.computeForwardQuat(this.tmpVfxDir, 0.10),
          radius: 2.95 * s, width: 0.66 * s,
          arcSweepRad: THREE.MathUtils.degToRad(185),
          colorHex, duration: 0.26, spinSpeed: 3.4,
        });
        this.spawnHitSparks(targetPos, { x: rx, y: 0.2, z: rz }, colorHex, 12, 0.85 * s);
        break;
      }

      case 'katana_arc_diag': {
        // 62° 巨型斜断袈裟刀弧 + 对齐斜裂痕
        const diagRoll = THREE.MathUtils.degToRad(62);
        this.crescentPool.spawn({
          px: origin.x, py: atkY, pz: origin.z,
          quat: this.computeForwardQuat(this.tmpVfxDir, diagRoll),
          radius: 3.45 * s, width: 0.84 * s,
          arcSweepRad: THREE.MathUtils.degToRad(165),
          colorHex, duration: 0.30, spinSpeed: 2.8,
        });
        this.riftLinePool.spawn({
          px: midX + fx * 0.4, py: atkY + 0.15, pz: midZ + fz * 0.4,
          quat: this.computeForwardQuat(this.tmpVfxDir, diagRoll),
          length: 5.4 * s, aspect: 36, colorHex, duration: 0.34,
        });
        this.spawnHitSparks(targetPos, { x: -fx, y: 0.5, z: -fz }, colorHex, 14, 1.0 * s);
        break;
      }

      case 'katana_thrust_line': {
        this.riftLinePool.spawn({
          px: origin.x + fx * 2.0 * s, py: atkY, pz: origin.z + fz * 2.0 * s,
          quat: this.computeNeedleQuat(this.tmpVfxDir, 0),
          length: 4.4 * s, aspect: 46, colorHex, duration: 0.26,
        });
        this.spawnMuzzleShockRing(origin, this.tmpVfxDir, colorHex, 0.78 * s);
        this.spawnHitSparks(targetPos, { x: -fx, y: 0.2, z: -fz }, colorHex, 10, 0.82 * s);
        break;
      }

      case 'blade_deflect_arc': {
        // 紧致交叉闪光 + 偏转小刀弧（严禁出现穹顶！）
        this.riftLinePool.spawn({
          px: origin.x + fx * 0.95, py: Math.max(1.3, origin.y), pz: origin.z + fz * 0.95,
          quat: this.computeForwardQuat(this.tmpVfxDir, 0.78),
          length: 1.85 * s, aspect: 32, colorHex, duration: 0.22,
          glintSize: Math.min(0.56, 0.52 * s),
        });
        this.riftLinePool.spawn({
          px: origin.x + fx * 0.95, py: Math.max(1.3, origin.y), pz: origin.z + fz * 0.95,
          quat: this.computeForwardQuat(this.tmpVfxDir, -0.78),
          length: 1.85 * s, aspect: 30, colorHex, duration: 0.22,
        });
        this.crescentPool.spawn({
          px: origin.x + fx * 0.35, py: Math.max(1.25, origin.y), pz: origin.z + fz * 0.35,
          quat: this.computeForwardQuat(this.tmpVfxDir, -0.62),
          radius: 1.65 * s, width: 0.36 * s,
          arcSweepRad: THREE.MathUtils.degToRad(85),
          colorHex, duration: 0.22, spinSpeed: -3.0,
        });
        this.spawnHitSparks(
          { x: origin.x + fx * 1.15, y: Math.max(1.35, origin.y), z: origin.z + fz * 1.15 },
          { x: fx, y: 0.35, z: fz }, colorHex, 10, 0.65 * s,
        );
        break;
      }

      case 'katana_whirl_ring': {
        // 双层错角 360° 剃刀旋风双环
        this.crescentPool.spawn({
          px: origin.x, py: Math.max(1.35, origin.y), pz: origin.z,
          quat: this.computeForwardQuat(this.tmpVfxDir, 0.28, 0.14),
          radius: 2.7 * s, width: 0.56 * s,
          arcSweepRad: THREE.MathUtils.degToRad(355),
          colorHex, duration: 0.36, spinSpeed: 7.4,
        });
        this.crescentPool.spawn({
          px: origin.x, py: Math.max(1.55, origin.y + 0.2), pz: origin.z,
          quat: this.computeForwardQuat(this.tmpVfxDir, -0.28, -0.14),
          radius: 3.35 * s, width: 0.50 * s,
          arcSweepRad: THREE.MathUtils.degToRad(355),
          colorHex, duration: 0.38, spinSpeed: -6.8, baseSpin: 1.4, delay: 0.03,
        });
        this.spawnHitSparks(targetPos, { x: rx, y: 0.25, z: rz }, colorHex, 14, 0.95 * s);
        break;
      }

      case 'katana_cleave_crater': {
        // 垂直 140° 下劈断岳扇 + 笔直地裂刀沟
        this.crescentPool.spawn({
          px: midX, py: 2.1, pz: midZ,
          quat: this.computeForwardQuat(this.tmpVfxDir, Math.PI * 0.5),
          radius: 3.55 * s, width: 0.80 * s,
          arcSweepRad: THREE.MathUtils.degToRad(140),
          colorHex, duration: 0.32, spinSpeed: -3.2,
        });
        this.tmpVfxDir.set(Math.sin(yaw), 0, Math.cos(yaw));
        this.riftLinePool.spawn({
          px: tx, py: 0.10, pz: tz,
          quat: this.computeNeedleQuat(this.tmpVfxDir, 0),
          length: 5.8 * s, aspect: 32, colorHex, duration: 0.48,
        });
        this.spawnFloorScorch({ x: tx, y: 0, z: tz }, 'skid', colorHex, Math.min(3.5, 2.7 * s), yaw);
        this.spawnMetalDebris({ x: tx, y: 0.25, z: tz }, { x: 0, y: 1, z: 0 }, 9, colorHex);
        this.spawnSmokeBurst({ x: tx, y: 0.2, z: tz }, 5, 0.82 * s);
        break;
      }

      case 'ult_solar_meteor': {
        // 漆黑日蚀核 + 精密金星盘环（后偏并侧转 ~42° 托衬轮廓，绝不竖切面门） + 240° 巨型月牙 + 延迟一闪断界线
        const haloYaw = yaw + 0.74;
        this.tmpVfxDir.set(Math.sin(haloYaw), 0, Math.cos(haloYaw));
        this.solarHaloPool.spawn({
          px: origin.x - fx * 1.05 + rx * 0.45, py: 3.20 * s, pz: origin.z - fz * 1.05 + rz * 0.45,
          quat: this.computeForwardQuat(this.tmpVfxDir, 0, -0.16),
          radius: 2.68 * s, colorHex, showEclipseDisc: true, duration: 0.96,
        });
        this.tmpVfxDir.set(Math.sin(yaw), 0, Math.cos(yaw));
        this.crescentPool.spawn({
          px: midX, py: 2.35, pz: midZ,
          quat: this.computeForwardQuat(this.tmpVfxDir, 0.59),
          radius: 4.55 * s, width: 1.12 * s,
          arcSweepRad: THREE.MathUtils.degToRad(240),
          colorHex, duration: 0.44, spinSpeed: 3.8,
        });
        this.riftLinePool.spawn({
          px: tx, py: 2.1, pz: tz,
          quat: this.computeForwardQuat(this.tmpVfxDir, 0.34),
          length: 11.4 * s, aspect: 42, colorHex, duration: 0.52, delay: 0.14,
        });
        this.riftLinePool.spawn({
          px: tx, py: 0.10, pz: tz,
          quat: this.computeNeedleQuat(this.tmpVfxDir, 0),
          length: 8.6 * s, aspect: 36, colorHex, duration: 0.56, delay: 0.08,
        });
        this.spawnFloorScorch({ x: tx, y: 0, z: tz }, 'crater', colorHex, Math.min(3.9, 3.4 * s), yaw);
        this.spawnMetalDebris({ x: tx, y: 0.3, z: tz }, { x: 0, y: 1, z: 0 }, 12, colorHex);
        this.spawnHitSparks(targetPos, { x: -fx, y: 0.45, z: -fz }, colorHex, 20, 1.2 * s);
        this.triggerDynamicLight(tx, 2.2, tz, colorHex, 10.0, 0.32);
        break;
      }

      // ======================================================================
      // TITAN (7 presets: 8棱工业活塞锥 + 推土V楔 + 玄武岩熔刺 + 铆钉防爆墙板)
      // ======================================================================
      case 'piston_cone_jab': {
        this.shockConePool.spawn({
          px: origin.x + fx * 0.15, py: origin.y, pz: origin.z + fz * 0.15,
          quat: this.computeForwardQuat(this.tmpVfxDir),
          mode: 'piston', length: 2.25 * s, radius: 0.78 * s,
          colorHex, duration: 0.22, showRings: true,
        });
        this.spawnSmokeBurst({ x: targetPos.x, y: Math.max(0.5, atkY - 0.3), z: targetPos.z }, 5, 0.72 * s);
        this.spawnHitSparks(targetPos, { x: -fx, y: 0.35, z: -fz }, 0xff9224, 10, 0.88 * s);
        break;
      }

      case 'bunker_sweep_wall': {
        this.shockConePool.spawn({
          px: origin.x + fx * 2.10, py: Math.max(1.05, origin.y - 0.15), pz: origin.z + fz * 2.10,
          quat: this.computeForwardQuat(this.tmpVfxDir),
          mode: 'wedge', length: 1.65 * s, radius: 1.48 * s,
          colorHex, duration: 0.28, showRings: false,
        });
        for (let i = 0; i < 2; i++) {
          const side = i === 0 ? -1 : 1;
          this.craterSpikePool.spawn({
            px: tx + rx * side * 1.15 * s,
            pz: tz + rz * side * 1.15 * s,
            radiusXZ: 0.42 * s, height: 1.32 * s,
            tiltAngle: 0.55, yaw: Math.atan2(rx * side, rz * side),
            colorHex, duration: 0.62,
          });
        }
        this.spawnSmokeBurst({ x: tx, y: 0.25, z: tz }, 7, 0.92 * s);
        this.spawnMetalDebris({ x: tx, y: 0.2, z: tz }, { x: 0, y: 1, z: 0 }, 8, 0x3b3532);
        break;
      }

      case 'magma_spike_burst': {
        // 5 根玄武岩熔脉尖刺簇 + 低环 + 弹跳碎石
        for (let i = 0; i < 5; i++) {
          const ang = (i / 5) * Math.PI * 2 + yaw;
          const dist = (0.75 + (i % 2) * 0.65) * s;
          this.craterSpikePool.spawn({
            px: tx + Math.sin(ang) * dist,
            pz: tz + Math.cos(ang) * dist,
            radiusXZ: (0.46 + (i % 2) * 0.14) * s,
            height: (0.76 + (i % 3) * 0.25) * s,
            tiltAngle: THREE.MathUtils.degToRad(24 + (i % 3) * 9),
            yaw: ang, colorHex, duration: 0.92, delay: i * 0.02,
          });
        }
        this.spawnShockwave({ x: tx, y: 0.12, z: tz }, colorHex, 3.8 * s, 0.34);
        this.spawnFloorScorch({ x: tx, y: 0, z: tz }, 'crater', colorHex, Math.min(3.4, 2.5 * s), yaw);
        this.spawnMetalDebris({ x: tx, y: 0.25, z: tz }, { x: 0, y: 1, z: 0 }, 12, 0x3b3532);
        this.spawnSmokeBurst({ x: tx, y: 0.22, z: tz }, 6, 0.92 * s);
        this.triggerDynamicLight(tx, 0.9, tz, colorHex, 7.5, 0.24);
        break;
      }

      case 'shoulder_ram_burst': {
        this.shockConePool.spawn({
          px: origin.x + fx * 2.15, py: Math.max(1.18, origin.y - 0.05), pz: origin.z + fz * 2.15,
          quat: this.computeForwardQuat(this.tmpVfxDir),
          mode: 'wedge', length: 1.95 * s, radius: 1.38 * s,
          colorHex, duration: 0.32, showRings: true,
        });
        for (let i = 0; i < 2; i++) {
          const side = i === 0 ? -1 : 1;
          this.craterSpikePool.spawn({
            px: origin.x + fx * 0.95 + rx * side * 1.32 * s,
            pz: origin.z + fz * 0.95 + rz * side * 1.32 * s,
            radiusXZ: 0.40 * s, height: 1.18 * s,
            tiltAngle: 0.62, yaw: Math.atan2(rx * side - fx * 0.4, rz * side - fz * 0.4),
            colorHex, duration: 0.56,
          });
        }
        this.spawnSmokeBurst({ x: midX, y: 0.24, z: midZ }, 8, 1.05 * s);
        this.spawnHitSparks(targetPos, { x: -fx, y: 0.35, z: -fz }, 0xff9224, 12, 1.0 * s);
        break;
      }

      case 'parry_shockwave': {
        // 平直厚重防爆墙板（严禁出现穹顶！）
        this.barrierPool.spawn({
          px: origin.x + fx * 1.35, py: Math.max(1.38, origin.y), pz: origin.z + fz * 1.35,
          quat: this.computeForwardQuat(this.tmpVfxDir),
          mode: 'fortress_slab', scale: 1.08 * s, colorHex, duration: 0.42,
        });
        this.spawnShockwave(
          { x: origin.x + fx * 1.75, y: Math.max(1.35, origin.y), z: origin.z + fz * 1.75 },
          colorHex, 3.2 * s, 0.26, this.tmpVfxDir,
        );
        this.spawnHitSparks(
          { x: origin.x + fx * 1.5, y: Math.max(1.35, origin.y), z: origin.z + fz * 1.5 },
          { x: fx, y: 0.25, z: fz }, 0xff9224, 10, 0.72 * s,
        );
        break;
      }

      case 'quake_spire_crater': {
        // 9 根玄武岩锯齿尖刺（内4外5错拍爆发）+ 双层地面冲击环
        for (let i = 0; i < 4; i++) {
          const ang = (i / 4) * Math.PI * 2 + yaw;
          this.craterSpikePool.spawn({
            px: tx + Math.sin(ang) * 1.15 * s,
            pz: tz + Math.cos(ang) * 1.15 * s,
            radiusXZ: 0.62 * s, height: (0.92 + (i % 2) * 0.48) * s,
            tiltAngle: THREE.MathUtils.degToRad(22 + (i % 2) * 12),
            yaw: ang, colorHex, duration: 1.08,
          });
        }
        for (let i = 0; i < 5; i++) {
          const ang = (i / 5) * Math.PI * 2 + yaw + 0.35;
          this.craterSpikePool.spawn({
            px: tx + Math.sin(ang) * 2.55 * s,
            pz: tz + Math.cos(ang) * 2.55 * s,
            radiusXZ: 0.50 * s, height: (0.67 + (i % 2) * 0.36) * s,
            tiltAngle: THREE.MathUtils.degToRad(36 + (i % 3) * 8),
            yaw: ang, colorHex, duration: 0.98, delay: 0.055,
          });
        }
        this.spawnShockwave({ x: tx, y: 0.12, z: tz }, colorHex, 4.6 * s, 0.34);
        this.spawnShockwave({ x: tx, y: 0.16, z: tz }, 0xff9224, 6.8 * s, 0.46);
        this.spawnFloorScorch({ x: tx, y: 0, z: tz }, 'crater', colorHex, Math.min(4.0, 3.6 * s), yaw);
        this.spawnMetalDebris({ x: tx, y: 0.30, z: tz }, { x: 0, y: 1, z: 0 }, 15, 0x3b3532);
        this.spawnSmokeBurst({ x: tx, y: 0.25, z: tz }, 9, 1.12 * s);
        this.triggerDynamicLight(tx, 1.1, tz, colorHex, 9.5, 0.30);
        break;
      }

      case 'ult_molten_quake': {
        // A low outward fracture wave leaves both torsos and the recovery visible.
        for (let i = 0; i < 9; i++) {
          const ang = (i / 9) * Math.PI * 2 + yaw + 0.14 * Math.sin(i * 4.5);
          const dist = (1.65 + (i % 3) * 0.58) * s;
          this.craterSpikePool.spawn({
            px: tx + Math.sin(ang) * dist,
            pz: tz + Math.cos(ang) * dist,
            radiusXZ: (0.49 + (i % 2) * 0.18) * s,
            height: (1.26 - (i % 3) * 0.26) * s,
            tiltAngle: THREE.MathUtils.degToRad(24 + (i % 3) * 9),
            yaw: ang, colorHex, duration: 0.66, delay: (i % 3) * 0.052,
          });
        }
        this.spawnShockwave({ x: tx, y: 0.12, z: tz }, 0xff9224, 5.4 * s, 0.36);
        this.spawnFloorScorch({ x: tx, y: 0, z: tz }, 'crater', colorHex, Math.min(4.2, 4.0 * s), yaw);
        this.spawnMetalDebris({ x: tx, y: 0.35, z: tz }, { x: 0, y: 1, z: 0 }, 20, 0x3b3532);
        this.spawnSmokeBurst({ x: tx, y: 0.30, z: tz }, 5, 0.68 * s);
        this.triggerDynamicLight(tx, 1.4, tz, colorHex, 11.0, 0.36);
        break;
      }

      // ======================================================================
      // PHANTOM (8 presets: 棱晶线框残影 + 扫描相位幕 + 5点绕行3D斩笼)
      // ======================================================================
      case 'twin_x_sparks': {
        this.riftLinePool.spawn({
          px: tx, py: atkY, pz: tz,
          quat: this.computeForwardQuat(this.tmpVfxDir, 0.70),
          length: 1.9 * s, aspect: 30, colorHex, duration: 0.24,
        });
        this.riftLinePool.spawn({
          px: tx, py: atkY, pz: tz,
          quat: this.computeForwardQuat(this.tmpVfxDir, -0.70),
          length: 1.9 * s, aspect: 30, colorHex, duration: 0.24, delay: 0.025,
        });
        this.diamondEchoPool.spawn({
          px: origin.x - fx * 0.72 * s + rx * 1.25 * s, py: 0, pz: origin.z - fz * 0.72 * s + rz * 1.25 * s,
          yaw, colorHex, scale: 0.78 * s, duration: 0.24,
        });
        this.spawnHitSparks(targetPos, { x: rx, y: 0.25, z: rz }, colorHex, 8, 0.72 * s);
        break;
      }

      case 'twin_helix_slash': {
        this.crescentPool.spawn({
          px: origin.x, py: atkY - 0.1, pz: origin.z,
          quat: this.computeForwardQuat(this.tmpVfxDir, THREE.MathUtils.degToRad(22)),
          radius: 2.25 * s, width: 0.44 * s,
          arcSweepRad: THREE.MathUtils.degToRad(150),
          colorHex, duration: 0.26, spinSpeed: 5.2,
        });
        this.crescentPool.spawn({
          px: origin.x, py: atkY + 0.18, pz: origin.z,
          quat: this.computeForwardQuat(this.tmpVfxDir, THREE.MathUtils.degToRad(-22)),
          radius: 2.55 * s, width: 0.42 * s,
          arcSweepRad: THREE.MathUtils.degToRad(150),
          colorHex, duration: 0.28, spinSpeed: -5.2, delay: 0.04,
        });
        this.diamondEchoPool.spawn({
          px: origin.x - rx * 0.72 * s, py: 0, pz: origin.z - rz * 0.72 * s,
          yaw, colorHex, scale: 0.88 * s, duration: 0.28,
        });
        this.spawnHitSparks(targetPos, { x: -fx, y: 0.3, z: -fz }, colorHex, 10, 0.80 * s);
        break;
      }

      case 'phase_strike_slash': {
        this.riftLinePool.spawn({
          px: tx, py: atkY + 0.15, pz: tz,
          quat: this.computeForwardQuat(this.tmpVfxDir, 0.66),
          length: 3.9 * s, aspect: 38, colorHex, duration: 0.30,
        });
        this.riftLinePool.spawn({
          px: tx, py: atkY + 0.15, pz: tz,
          quat: this.computeForwardQuat(this.tmpVfxDir, -0.66),
          length: 3.9 * s, aspect: 38, colorHex, duration: 0.30, delay: 0.02,
        });
        this.diamondEchoPool.spawn({
          px: origin.x - fx * 1.15 * s - rx * 1.10 * s, py: 0, pz: origin.z - fz * 1.15 * s - rz * 1.10 * s,
          yaw, colorHex, scale: 0.90 * s, duration: 0.34,
        });
        this.spawnHitSparks(targetPos, { x: -fx, y: 0.35, z: -fz }, colorHex, 12, 0.90 * s);
        break;
      }

      case 'blink_cut_line': {
        this.riftLinePool.spawn({
          px: midX, py: atkY, pz: midZ,
          quat: this.computeNeedleQuat(this.tmpVfxDir, 0),
          length: 4.8 * s, aspect: 44, colorHex, duration: 0.32,
        });
        this.diamondEchoPool.spawn({
          px: THREE.MathUtils.lerp(origin.x, tx, 0.26), py: 0,
          pz: THREE.MathUtils.lerp(origin.z, tz, 0.26),
          yaw, colorHex, scale: 0.92 * s, duration: 0.34,
        });
        this.diamondEchoPool.spawn({
          px: THREE.MathUtils.lerp(origin.x, tx, 0.68), py: 0,
          pz: THREE.MathUtils.lerp(origin.z, tz, 0.68),
          yaw, colorHex, scale: 0.92 * s, duration: 0.36, delay: 0.035,
        });
        this.spawnHitSparks(targetPos, { x: -fx, y: 0.2, z: -fz }, colorHex, 10, 0.80 * s);
        break;
      }

      case 'parry_blink': {
        // 扫描相位幕 + 双侧偏位棱晶残影（严禁出现穹顶！）
        this.barrierPool.spawn({
          px: origin.x + fx * 1.15, py: Math.max(1.55, origin.y + 0.1), pz: origin.z + fz * 1.15,
          quat: this.computeForwardQuat(this.tmpVfxDir),
          mode: 'phase_veil', scale: 1.0 * s, colorHex, duration: 0.34,
        });
        this.diamondEchoPool.spawn({
          px: origin.x + rx * 1.08 * s, py: 0, pz: origin.z + rz * 1.08 * s,
          yaw: yaw - 0.18, colorHex, scale: 0.95 * s, duration: 0.38,
        });
        this.diamondEchoPool.spawn({
          px: origin.x - rx * 1.08 * s, py: 0, pz: origin.z - rz * 1.08 * s,
          yaw: yaw + 0.18, colorHex, scale: 0.95 * s, duration: 0.38, delay: 0.02,
        });
        break;
      }

      case 'mirage_scissor_rings': {
        this.crescentPool.spawn({
          px: origin.x, py: Math.max(1.4, origin.y), pz: origin.z,
          quat: this.computeForwardQuat(this.tmpVfxDir, THREE.MathUtils.degToRad(28), 0.10),
          radius: 2.7 * s, width: 0.48 * s,
          arcSweepRad: THREE.MathUtils.degToRad(320),
          colorHex, duration: 0.34, spinSpeed: 7.2,
        });
        this.crescentPool.spawn({
          px: origin.x, py: Math.max(1.4, origin.y), pz: origin.z,
          quat: this.computeForwardQuat(this.tmpVfxDir, THREE.MathUtils.degToRad(-28), -0.10),
          radius: 2.7 * s, width: 0.48 * s,
          arcSweepRad: THREE.MathUtils.degToRad(320),
          colorHex, duration: 0.34, spinSpeed: -7.2, baseSpin: 1.8,
        });
        this.diamondEchoPool.spawn({
          px: origin.x + rx * 1.55 * s, py: 0, pz: origin.z + rz * 1.55 * s,
          yaw: yaw - 0.4, colorHex, scale: 0.88 * s, duration: 0.36,
        });
        this.diamondEchoPool.spawn({
          px: origin.x - rx * 1.55 * s, py: 0, pz: origin.z - rz * 1.55 * s,
          yaw: yaw + 0.4, colorHex, scale: 0.88 * s, duration: 0.36, delay: 0.03,
        });
        this.spawnHitSparks(targetPos, { x: rx, y: 0.3, z: rz }, colorHex, 12, 0.90 * s);
        break;
      }

      case 'phase_dive_xcrater': {
        // 4 根天坠竖直菱针 + 地面巨型 X 裂纹 + 双残影
        this.tmpVfxDir.set(0, 1, 0);
        for (let i = 0; i < 4; i++) {
          const ang = (i / 4) * Math.PI * 2 + 0.78 + yaw;
          const r = 1.25 * s;
          this.riftLinePool.spawn({
            px: tx + Math.sin(ang) * r, py: 3.1 * s, pz: tz + Math.cos(ang) * r,
            quat: this.computeNeedleQuat(this.tmpVfxDir, ang, true),
            length: 6.2 * s, aspect: 36, colorHex, duration: 0.36, delay: i * 0.025,
          });
        }
        this.tmpVfxDir.set(Math.sin(yaw + 0.785), 0, Math.cos(yaw + 0.785));
        this.riftLinePool.spawn({
          px: tx, py: 0.10, pz: tz,
          quat: this.computeNeedleQuat(this.tmpVfxDir, 0),
          length: 5.5 * s, aspect: 34, colorHex, duration: 0.50,
        });
        this.tmpVfxDir.set(Math.sin(yaw - 0.785), 0, Math.cos(yaw - 0.785));
        this.riftLinePool.spawn({
          px: tx, py: 0.10, pz: tz,
          quat: this.computeNeedleQuat(this.tmpVfxDir, 0),
          length: 5.5 * s, aspect: 34, colorHex, duration: 0.50,
        });
        this.diamondEchoPool.spawn({
          px: tx + rx * 1.9 * s, py: 0, pz: tz + rz * 1.9 * s,
          yaw: yaw - 0.5, colorHex, scale: 0.90 * s, duration: 0.42,
        });
        this.diamondEchoPool.spawn({
          px: tx - rx * 1.9 * s, py: 0, pz: tz - rz * 1.9 * s,
          yaw: yaw + 0.5, colorHex, scale: 0.90 * s, duration: 0.42, delay: 0.03,
        });
        this.spawnShockwave({ x: tx, y: 0.12, z: tz }, colorHex, 4.6 * s, 0.34);
        this.spawnFloorScorch({ x: tx, y: 0, z: tz }, 'crater', colorHex, Math.min(3.3, 2.6 * s), yaw);
        this.spawnHitSparks(targetPos, { x: 0, y: 1, z: 0 }, colorHex, 12, 0.92 * s);
        break;
      }

      case 'ult_zero_blitz': {
        // 5 尊绕行流线翼刃全息残影 + 5 组 13m 交叉剃刀断界裂线组成 3D 斩击牢笼
        for (let i = 0; i < 5; i++) {
          const ang = (i / 5) * Math.PI * 2 + yaw + 0.32;
          this.diamondEchoPool.spawn({
            px: tx, py: 0, pz: tz, yaw: ang, colorHex,
            scale: 0.82 * s, duration: 0.88, delay: i * 0.02,
            orbitCenterX: tx, orbitCenterZ: tz,
            orbitRadius: 3.55 * s, orbitAngle: ang, orbitSpeed: 0.85,
          });
          const pitch = (i - 2) * 0.34;
          this.tmpVfxDir.set(Math.sin(ang) * Math.cos(pitch), Math.sin(pitch), Math.cos(ang) * Math.cos(pitch)).normalize();
          this.riftLinePool.spawn({
            px: tx, py: 2.15 + ((i % 3) - 1) * 0.48, pz: tz,
            quat: this.computeNeedleQuat(this.tmpVfxDir, (i % 2 === 0 ? 1 : -1) * 0.48),
            length: 13.0 * s, aspect: 44 + (i % 3) * 2,
            colorHex, duration: 0.62, delay: i * 0.04,
          });
        }
        this.tmpVfxDir.set(Math.sin(yaw + 0.785), 0, Math.cos(yaw + 0.785));
        this.riftLinePool.spawn({
          px: tx, py: 0.11, pz: tz,
          quat: this.computeNeedleQuat(this.tmpVfxDir, 0),
          length: 9.2 * s, aspect: 38, colorHex, duration: 0.68, delay: 0.08,
        });
        this.tmpVfxDir.set(Math.sin(yaw - 0.785), 0, Math.cos(yaw - 0.785));
        this.riftLinePool.spawn({
          px: tx, py: 0.11, pz: tz,
          quat: this.computeNeedleQuat(this.tmpVfxDir, 0),
          length: 9.2 * s, aspect: 38, colorHex, duration: 0.68, delay: 0.12,
        });
        this.spawnFloorScorch({ x: tx, y: 0, z: tz }, 'crater', colorHex, Math.min(3.8, 3.3 * s), yaw);
        this.spawnHitSparks(targetPos, { x: -fx, y: 0.4, z: -fz }, colorHex, 20, 1.2 * s);
        this.triggerDynamicLight(tx, 2.0, tz, colorHex, 9.8, 0.34);
        break;
      }

      // ======================================================================
      // v8.0 WUKONG (8 presets: 翠玉金箍棒花 + 祥云旋轮 + 通天定海神针)
      // ======================================================================
      case 'staff_jade_poke': {
        this.shockConePool.spawn({
          px: origin.x + fx * 0.4, py: origin.y, pz: origin.z + fz * 0.4,
          quat: this.computeForwardQuat(this.tmpVfxDir),
          mode: 'rings_only', length: 3.4 * s, radius: 0.58 * s,
          colorHex, duration: 0.22, showRings: true,
        });
        this.riftLinePool.spawn({
          px: midX, py: atkY, pz: midZ,
          quat: this.computeNeedleQuat(this.tmpVfxDir, 0),
          length: 4.2 * s, aspect: 30, colorHex: 0xffd666, glintSize: 0.6, duration: 0.20,
        });
        this.spawnMuzzleShockRing(targetPos, this.tmpVfxDir, colorHex, 0.95 * s);
        this.spawnHitSparks(targetPos, { x: -fx, y: 0.35, z: -fz }, 0xffd666, 12, 0.85 * s);
        break;
      }

      case 'staff_cloud_sweep': {
        this.crescentPool.spawn({
          px: midX, py: atkY, pz: midZ,
          quat: this.computeForwardQuat(this.tmpVfxDir, 0.12),
          radius: 2.85 * s, width: 0.72 * s,
          arcSweepRad: THREE.MathUtils.degToRad(215),
          colorHex, duration: 0.28, spinSpeed: 4.2,
        });
        this.crescentPool.spawn({
          px: midX, py: atkY + 0.14, pz: midZ,
          quat: this.computeForwardQuat(this.tmpVfxDir, -0.08),
          radius: 2.35 * s, width: 0.36 * s,
          arcSweepRad: THREE.MathUtils.degToRad(190),
          colorHex: 0xffd666, duration: 0.25, spinSpeed: -3.2,
        });
        this.spawnHitSparks(targetPos, { x: rx, y: 0.35, z: rz }, colorHex, 14, 0.92 * s);
        break;
      }

      case 'staff_pillar_burst': {
        // 立棍劈山：竖直向下翠玉金光柱 + 地面双向云纹波
        this.tmpVfxDir.set(0, 1, 0);
        this.shockConePool.spawn({
          px: tx, py: 0.12, pz: tz,
          quat: this.computeForwardQuat(this.tmpVfxDir),
          mode: 'rings_only', length: 5.2 * s, radius: 1.55 * s,
          colorHex, duration: 0.36, showRings: true,
        });
        this.riftLinePool.spawn({
          px: tx, py: 2.4, pz: tz,
          quat: this.computeNeedleQuat(this.tmpVfxDir, 0),
          length: 6.4 * s, aspect: 22, colorHex: 0xffd666, glintSize: 0.9, duration: 0.34,
        });
        this.spawnShockwave({ x: tx, y: 0.14, z: tz }, colorHex, 4.8 * s, 0.34);
        this.spawnFloorScorch({ x: tx, y: 0, z: tz }, 'crater', colorHex, 2.4 * s, yaw);
        this.spawnHitSparks(targetPos, { x: 0, y: 1, z: 0 }, 0xffd666, 18, 1.05 * s);
        break;
      }

      case 'staff_vault_trail': {
        this.shockConePool.spawn({
          px: origin.x + fx * 0.5, py: origin.y, pz: origin.z + fz * 0.5,
          quat: this.computeForwardQuat(this.tmpVfxDir),
          mode: 'fluted', length: 4.1 * s, radius: 0.72 * s,
          colorHex, duration: 0.24, showRings: true,
        });
        this.spawnMuzzleShockRing(origin, this.tmpVfxDir, 0xffd666, 1.15 * s);
        this.spawnHitSparks(targetPos, { x: -fx, y: 0.3, z: -fz }, colorHex, 12, 0.9 * s);
        break;
      }

      case 'staff_wheel_deflect': {
        // 棍花御风：正前方高速旋转的翠玉金轮护盾
        this.solarHaloPool.spawn({
          px: origin.x + fx * 1.18, py: Math.max(1.45, origin.y), pz: origin.z + fz * 1.18,
          quat: this.computeForwardQuat(this.tmpVfxDir),
          radius: 1.75 * s, colorHex, showEclipseDisc: false, duration: 0.38,
        });
        this.crescentPool.spawn({
          px: origin.x + fx * 1.22, py: Math.max(1.45, origin.y), pz: origin.z + fz * 1.22,
          quat: this.computeForwardQuat(this.tmpVfxDir, Math.PI * 0.5),
          radius: 1.55 * s, width: 0.44 * s,
          arcSweepRad: THREE.MathUtils.degToRad(320),
          colorHex: 0xffd666, duration: 0.32, spinSpeed: 10.5,
        });
        this.spawnHitSparks({ x: origin.x + fx * 1.3, y: origin.y, z: origin.z + fz * 1.3 }, { x: fx, y: 0.4, z: fz }, 0xffd666, 10, 0.78 * s);
        break;
      }

      case 'staff_whirl_vortex': {
        // 风火轮棍舞：双层错向 360° 翠玉+鎏金风火轮
        for (let i = 0; i < 2; i++) {
          this.crescentPool.spawn({
            px: origin.x, py: Math.max(1.3, origin.y + i * 0.42), pz: origin.z,
            quat: this.computeForwardQuat(this.tmpVfxDir, i === 0 ? 0.16 : -0.18),
            radius: (3.25 - i * 0.45) * s, width: 0.78 * s,
            arcSweepRad: THREE.MathUtils.degToRad(330),
            colorHex: i === 0 ? colorHex : 0xffd666,
            duration: 0.42, spinSpeed: i === 0 ? 8.8 : -7.4,
          });
        }
        this.spawnShockwave({ x: origin.x, y: 0.25, z: origin.z }, colorHex, 5.2 * s, 0.36);
        this.spawnHitSparks(targetPos, { x: rx, y: 0.5, z: rz }, colorHex, 16, 1.0 * s);
        break;
      }

      case 'staff_sky_crater': {
        this.tmpVfxDir.set(0, 1, 0);
        this.shockConePool.spawn({
          px: tx, py: 0.12, pz: tz,
          quat: this.computeForwardQuat(this.tmpVfxDir),
          mode: 'fluted', length: 7.4 * s, radius: 1.85 * s,
          colorHex, duration: 0.46, showRings: true,
        });
        this.solarHaloPool.spawn({
          px: tx, py: 0.25, pz: tz,
          quat: this.computeForwardQuat(this.tmpVfxDir),
          radius: 3.4 * s, colorHex: 0xffd666, showEclipseDisc: false, duration: 0.56,
        });
        this.spawnShockwave({ x: tx, y: 0.14, z: tz }, colorHex, 6.4 * s, 0.42);
        this.spawnFloorScorch({ x: tx, y: 0, z: tz }, 'crater', colorHex, Math.min(4.0, 3.6 * s), yaw);
        this.spawnSmokeBurst({ x: tx, y: 0.25, z: tz }, 8, 1.05 * s);
        this.triggerDynamicLight(tx, 1.8, tz, colorHex, 9.8, 0.34);
        break;
      }

      case 'ult_heaven_pillar': {
        // 定海神针终极爆发：通天巨型翠玉金柱 + 三层同心祥云光轮 + 放射翠雷
        this.tmpVfxDir.set(0, 1, 0);
        this.shockConePool.spawn({
          px: tx, py: 0.10, pz: tz,
          quat: this.computeForwardQuat(this.tmpVfxDir),
          mode: 'fluted', length: 11.5 * s, radius: 2.25 * s,
          colorHex, duration: 0.72, showRings: true,
        });
        this.riftLinePool.spawn({
          px: tx, py: 4.8, pz: tz,
          quat: this.computeNeedleQuat(this.tmpVfxDir, 0),
          length: 12.0 * s, aspect: 16, colorHex: 0xffd666, glintSize: 1.4, duration: 0.68,
        });
        for (let i = 0; i < 3; i++) {
          this.solarHaloPool.spawn({
            px: tx, py: 0.6 + i * 1.45, pz: tz,
            quat: this.computeForwardQuat(this.tmpVfxDir),
            radius: (4.2 - i * 0.75) * s,
            colorHex: i === 1 ? 0xffd666 : colorHex,
            showEclipseDisc: false, duration: 0.78, delay: i * 0.04,
          });
        }
        for (let i = 0; i < 4; i++) {
          const a = (i / 4) * Math.PI * 2 + yaw;
          this.lightningPool.spawn({
            sx: tx, sy: 5.5, sz: tz,
            ex: tx + Math.sin(a) * 4.4 * s, ey: 0.15, ez: tz + Math.cos(a) * 4.4 * s,
            colorHex, segments: 7, forkCount: 1, width: 0.14 * s, jitter: 0.45 * s, duration: 0.36,
          });
        }
        this.spawnShockwave({ x: tx, y: 0.14, z: tz }, colorHex, 7.6 * s, 0.48);
        this.spawnFloorScorch({ x: tx, y: 0, z: tz }, 'crater', colorHex, 4.4 * s, yaw);
        this.spawnHitSparks(targetPos, { x: 0, y: 1, z: 0 }, 0xffd666, 22, 1.3 * s);
        this.triggerDynamicLight(tx, 2.8, tz, colorHex, 12.0, 0.42);
        break;
      }

      // ======================================================================
      // v8.0 GLACIER (8 presets: 螺旋冰钻音爆 + 棱柱冰晶刺簇 + 六芒霜冻走廊)
      // ======================================================================
      case 'lance_frost_pierce': {
        this.shockConePool.spawn({
          px: origin.x + fx * 0.3, py: origin.y, pz: origin.z + fz * 0.3,
          quat: this.computeForwardQuat(this.tmpVfxDir),
          mode: 'fluted', length: 3.6 * s, radius: 0.46 * s,
          colorHex, duration: 0.22, showRings: true,
        });
        this.riftLinePool.spawn({
          px: midX, py: atkY, pz: midZ,
          quat: this.computeNeedleQuat(this.tmpVfxDir, 0),
          length: 4.8 * s, aspect: 44, colorHex: 0xd8f3ff, glintSize: 0.7, duration: 0.22,
        });
        this.spawnHitSparks(targetPos, { x: -fx, y: 0.3, z: -fz }, 0xd8f3ff, 12, 0.85 * s);
        break;
      }

      case 'lance_ice_arc': {
        this.crescentPool.spawn({
          px: midX, py: atkY, pz: midZ,
          quat: this.computeForwardQuat(this.tmpVfxDir, 1.15),
          radius: 2.55 * s, width: 0.54 * s,
          arcSweepRad: THREE.MathUtils.degToRad(165),
          colorHex, duration: 0.26, spinSpeed: 3.6,
        });
        this.craterSpikePool.spawn({
          px: tx, pz: tz, radiusXZ: 0.42 * s, height: 1.45 * s,
          tiltAngle: THREE.MathUtils.degToRad(18), yaw, colorHex: 0xd8f3ff, duration: 0.52,
        });
        this.spawnHitSparks(targetPos, { x: -fx, y: 0.6, z: -fz }, colorHex, 12, 0.9 * s);
        break;
      }

      case 'lance_spiral_drill': {
        // 螺旋穿甲钻：高速贯穿音爆双锥 + 三道爆破冰环 + 冰柱突刺
        this.shockConePool.spawn({
          px: origin.x + fx * 0.4, py: origin.y, pz: origin.z + fz * 0.4,
          quat: this.computeForwardQuat(this.tmpVfxDir),
          mode: 'fluted', length: 5.4 * s, radius: 1.05 * s,
          colorHex, duration: 0.34, showRings: true,
        });
        this.shockConePool.spawn({
          px: origin.x + fx * 0.7, py: origin.y, pz: origin.z + fz * 0.7,
          quat: this.computeForwardQuat(this.tmpVfxDir),
          mode: 'rings_only', length: 4.8 * s, radius: 1.35 * s,
          colorHex: 0xd8f3ff, duration: 0.30, showRings: true,
        });
        for (let i = 0; i < 3; i++) {
          const a = yaw + (i - 1) * 0.55;
          this.craterSpikePool.spawn({
            px: tx + Math.sin(a) * 0.85 * s, pz: tz + Math.cos(a) * 0.85 * s,
            radiusXZ: 0.38 * s, height: (1.55 - Math.abs(i - 1) * 0.3) * s,
            tiltAngle: THREE.MathUtils.degToRad(26), yaw: a, colorHex, duration: 0.78,
          });
        }
        this.spawnHitSparks(targetPos, { x: fx, y: 0.4, z: fz }, 0xd8f3ff, 18, 1.1 * s);
        break;
      }

      case 'lance_joust_cone': {
        this.shockConePool.spawn({
          px: origin.x + fx * 0.35, py: origin.y, pz: origin.z + fz * 0.35,
          quat: this.computeForwardQuat(this.tmpVfxDir),
          mode: 'fluted', length: 4.6 * s, radius: 0.88 * s,
          colorHex, duration: 0.26, showRings: true,
        });
        this.spawnMuzzleShockRing(origin, this.tmpVfxDir, 0xd8f3ff, 1.2 * s);
        this.spawnHitSparks(targetPos, { x: -fx, y: 0.25, z: -fz }, colorHex, 14, 0.92 * s);
        break;
      }

      case 'lance_frost_wall': {
        // 霜盾壁垒：晶面防爆盾 + 六角寒霜冲击环
        this.barrierPool.spawn({
          px: origin.x + fx * 1.30, py: Math.max(1.42, origin.y), pz: origin.z + fz * 1.30,
          quat: this.computeForwardQuat(this.tmpVfxDir),
          mode: 'fortress_slab', scale: 1.05 * s, colorHex, duration: 0.42,
        });
        this.spawnShockwave({ x: origin.x + fx * 1.55, y: Math.max(1.4, origin.y), z: origin.z + fz * 1.55 }, 0xd8f3ff, 3.1 * s, 0.28, this.tmpVfxDir);
        this.spawnHitSparks({ x: origin.x + fx * 1.4, y: origin.y, z: origin.z + fz * 1.4 }, { x: fx, y: 0.35, z: fz }, 0xd8f3ff, 12, 0.8 * s);
        break;
      }

      case 'lance_nova_spires': {
        // 冰棘回旋刺：8 根放射状极冻水晶棱柱 + 360° 寒霜冲击环
        for (let i = 0; i < 8; i++) {
          const a = (i / 8) * Math.PI * 2 + yaw;
          this.craterSpikePool.spawn({
            px: origin.x + Math.sin(a) * 2.35 * s,
            pz: origin.z + Math.cos(a) * 2.35 * s,
            radiusXZ: 0.36 * s,
            height: (1.65 + (i % 2) * 0.45) * s,
            tiltAngle: THREE.MathUtils.degToRad(24),
            yaw: a,
            colorHex: i % 2 === 0 ? colorHex : 0xd8f3ff,
            duration: 0.85,
            delay: (i % 2) * 0.04,
          });
        }
        this.spawnShockwave({ x: origin.x, y: 0.18, z: origin.z }, colorHex, 5.4 * s, 0.38);
        this.spawnHitSparks(targetPos, { x: 0, y: 1, z: 0 }, 0xd8f3ff, 16, 1.0 * s);
        break;
      }

      case 'lance_meteor_glacier': {
        for (let i = 0; i < 7; i++) {
          const a = (i / 7) * Math.PI * 2 + yaw;
          this.craterSpikePool.spawn({
            px: tx + Math.sin(a) * 1.75 * s,
            pz: tz + Math.cos(a) * 1.75 * s,
            radiusXZ: 0.44 * s,
            height: (1.95 + (i % 2) * 0.55) * s,
            tiltAngle: THREE.MathUtils.degToRad(20),
            yaw: a,
            colorHex: i % 2 === 0 ? colorHex : 0xd8f3ff,
            duration: 0.96,
            delay: i * 0.025,
          });
        }
        this.spawnShockwave({ x: tx, y: 0.14, z: tz }, colorHex, 5.8 * s, 0.40);
        this.spawnFloorScorch({ x: tx, y: 0, z: tz }, 'crater', colorHex, 3.6 * s, yaw);
        this.spawnHitSparks(targetPos, { x: 0, y: 1, z: 0 }, 0xd8f3ff, 18, 1.15 * s);
        this.triggerDynamicLight(tx, 1.6, tz, colorHex, 9.6, 0.34);
        break;
      }

      case 'ult_absolute_zero': {
        // 永冻贯星终极爆发：巨型超音速螺旋钻锥 + 10 根冰川走廊尖刺 + 六芒冰裂光束
        this.shockConePool.spawn({
          px: origin.x + fx * 0.5, py: Math.max(1.5, origin.y), pz: origin.z + fz * 0.5,
          quat: this.computeForwardQuat(this.tmpVfxDir),
          mode: 'fluted', length: 9.8 * s, radius: 1.95 * s,
          colorHex, duration: 0.56, showRings: true,
        });
        for (let i = 0; i < 10; i++) {
          const frac = (i % 5) / 4;
          const side = i < 5 ? 1 : -1;
          const px = THREE.MathUtils.lerp(origin.x, tx, frac) + rx * side * (1.2 + frac * 1.1) * s;
          const pz = THREE.MathUtils.lerp(origin.z, tz, frac) + rz * side * (1.2 + frac * 1.1) * s;
          this.craterSpikePool.spawn({
            px, pz,
            radiusXZ: 0.46 * s,
            height: (1.55 + frac * 1.25) * s,
            tiltAngle: THREE.MathUtils.degToRad(22),
            yaw: yaw + side * 0.55,
            colorHex: i % 2 === 0 ? colorHex : 0xd8f3ff,
            duration: 0.92,
            delay: frac * 0.14,
          });
        }
        this.tmpVfxDir.set(rx, 0, rz).normalize();
        for (let i = 0; i < 3; i++) {
          this.riftLinePool.spawn({
            px: tx, py: 2.0, pz: tz,
            quat: this.computeNeedleQuat(this.tmpVfxDir, (i / 3) * Math.PI),
            length: 9.5 * s, aspect: 36, colorHex: 0xd8f3ff, glintSize: 1.0, duration: 0.54,
          });
        }
        this.spawnShockwave({ x: tx, y: 0.14, z: tz }, colorHex, 7.2 * s, 0.44);
        this.spawnFloorScorch({ x: tx, y: 0, z: tz }, 'crater', colorHex, 4.2 * s, yaw);
        this.spawnHitSparks(targetPos, { x: fx, y: 0.5, z: fz }, 0xd8f3ff, 24, 1.3 * s);
        this.triggerDynamicLight(tx, 2.2, tz, colorHex, 11.5, 0.40);
        break;
      }

      // ======================================================================
      // v8.0 REAPER (8 presets: 巨型绯红月镰弧 + 血月蚀轮 + 荆棘虚空斩)
      // ======================================================================
      case 'scythe_rose_hook': {
        this.crescentPool.spawn({
          px: midX, py: atkY, pz: midZ,
          quat: this.computeForwardQuat(this.tmpVfxDir, -0.26),
          radius: 3.1 * s, width: 0.82 * s,
          arcSweepRad: THREE.MathUtils.degToRad(235),
          colorHex, duration: 0.28, spinSpeed: -4.4,
        });
        this.spawnHitSparks(targetPos, { x: -rx, y: 0.3, z: -rz }, colorHex, 12, 0.9 * s);
        break;
      }

      case 'scythe_crescent_rise': {
        this.crescentPool.spawn({
          px: midX, py: atkY + 0.2, pz: midZ,
          quat: this.computeForwardQuat(this.tmpVfxDir, 1.28),
          radius: 3.0 * s, width: 0.78 * s,
          arcSweepRad: THREE.MathUtils.degToRad(220),
          colorHex, duration: 0.28, spinSpeed: 4.8,
        });
        this.riftLinePool.spawn({
          px: tx, py: atkY + 0.1, pz: tz,
          quat: this.computeForwardQuat(this.tmpVfxDir, 1.15),
          length: 4.4 * s, aspect: 34, colorHex: 0xff9ec7, duration: 0.24,
        });
        this.spawnHitSparks(targetPos, { x: 0, y: 0.9, z: 0 }, colorHex, 14, 0.95 * s);
        break;
      }

      case 'scythe_guillotine_rift': {
        // 断首重镰：巨型垂直血月镰弧 + 空间暗核裂痕
        this.crescentPool.spawn({
          px: midX, py: atkY + 0.4, pz: midZ,
          quat: this.computeForwardQuat(this.tmpVfxDir, Math.PI * 0.5),
          radius: 3.65 * s, width: 0.98 * s,
          arcSweepRad: THREE.MathUtils.degToRad(200),
          colorHex, duration: 0.36, spinSpeed: -4.2,
        });
        this.riftLinePool.spawn({
          px: tx, py: atkY, pz: tz,
          quat: this.computeNeedleQuat(this.tmpVfxDir, Math.PI * 0.5),
          length: 6.2 * s, aspect: 26, colorHex, glintSize: 0.85, duration: 0.34,
        });
        this.spawnShockwave({ x: tx, y: 0.14, z: tz }, colorHex, 4.4 * s, 0.32);
        this.spawnHitSparks(targetPos, { x: -fx, y: 0.5, z: -fz }, 0xff9ec7, 18, 1.1 * s);
        break;
      }

      case 'scythe_mist_reap': {
        this.crescentPool.spawn({
          px: midX, py: atkY, pz: midZ,
          quat: this.computeForwardQuat(this.tmpVfxDir, 0.35),
          radius: 2.75 * s, width: 0.68 * s,
          arcSweepRad: THREE.MathUtils.degToRad(205),
          colorHex, duration: 0.26, spinSpeed: 5.2,
        });
        this.diamondEchoPool.spawn({
          px: origin.x, py: 0, pz: origin.z,
          yaw, colorHex, scale: 0.94 * s, duration: 0.34,
        });
        this.spawnHitSparks(targetPos, { x: -fx, y: 0.3, z: -fz }, colorHex, 12, 0.88 * s);
        break;
      }

      case 'scythe_thorn_deflect': {
        this.barrierPool.spawn({
          px: origin.x + fx * 1.18, py: Math.max(1.4, origin.y), pz: origin.z + fz * 1.18,
          quat: this.computeForwardQuat(this.tmpVfxDir),
          mode: 'phase_veil', scale: 1.12 * s, colorHex, duration: 0.36,
        });
        this.crescentPool.spawn({
          px: origin.x + fx * 1.25, py: Math.max(1.4, origin.y), pz: origin.z + fz * 1.25,
          quat: this.computeForwardQuat(this.tmpVfxDir, -0.58),
          radius: 2.2 * s, width: 0.52 * s,
          arcSweepRad: THREE.MathUtils.degToRad(210),
          colorHex: 0xff9ec7, duration: 0.28, spinSpeed: 6.2,
        });
        this.spawnHitSparks({ x: origin.x + fx * 1.3, y: origin.y, z: origin.z + fz * 1.3 }, { x: fx, y: 0.35, z: fz }, colorHex, 10, 0.8 * s);
        break;
      }

      case 'scythe_spiral_moons': {
        // 绯月回旋镰：三道交错斜角血月镰弧
        const tilts = [-0.42, 0.42, 0.0];
        for (let i = 0; i < 3; i++) {
          this.crescentPool.spawn({
            px: origin.x, py: Math.max(1.35, origin.y + (i - 1) * 0.35), pz: origin.z,
            quat: this.computeForwardQuat(this.tmpVfxDir, tilts[i]),
            radius: (3.35 - i * 0.25) * s, width: 0.72 * s,
            arcSweepRad: THREE.MathUtils.degToRad(295),
            colorHex: i === 2 ? 0xff9ec7 : colorHex,
            duration: 0.40, spinSpeed: i % 2 === 0 ? 7.2 : -7.2,
          });
        }
        this.spawnShockwave({ x: origin.x, y: 0.2, z: origin.z }, colorHex, 4.8 * s, 0.34);
        this.spawnHitSparks(targetPos, { x: rx, y: 0.45, z: rz }, colorHex, 16, 1.0 * s);
        break;
      }

      case 'scythe_moon_crater': {
        this.crescentPool.spawn({
          px: tx, py: 1.85, pz: tz,
          quat: this.computeForwardQuat(this.tmpVfxDir, Math.PI * 0.5),
          radius: 4.1 * s, width: 1.05 * s,
          arcSweepRad: THREE.MathUtils.degToRad(220),
          colorHex, duration: 0.42, spinSpeed: -3.6,
        });
        this.solarHaloPool.spawn({
          px: tx, py: 2.1, pz: tz,
          quat: this.computeForwardQuat(this.tmpVfxDir),
          radius: 2.6 * s, colorHex, showEclipseDisc: true, duration: 0.56,
        });
        this.spawnShockwave({ x: tx, y: 0.14, z: tz }, colorHex, 5.4 * s, 0.38);
        this.spawnFloorScorch({ x: tx, y: 0, z: tz }, 'crater', colorHex, 3.4 * s, yaw);
        this.spawnHitSparks(targetPos, { x: 0, y: 1, z: 0 }, 0xff9ec7, 18, 1.15 * s);
        this.triggerDynamicLight(tx, 1.8, tz, colorHex, 9.8, 0.36);
        break;
      }

      case 'ult_crimson_eclipse': {
        // 绯月断魂终极爆发：巨型黑核绯红血月 + 4 道交错巨镰月弧 + X 型空间荆棘裂线
        this.solarHaloPool.spawn({
          px: tx, py: 2.55, pz: tz,
          quat: this.computeForwardQuat(this.tmpVfxDir),
          radius: 4.15 * s, colorHex, showEclipseDisc: true, duration: 0.86,
        });
        const angles = [0.55, -0.55, 1.48, -1.48];
        for (let i = 0; i < 4; i++) {
          this.crescentPool.spawn({
            px: tx, py: 2.0 + (i % 2 === 0 ? 0.35 : -0.25), pz: tz,
            quat: this.computeForwardQuat(this.tmpVfxDir, angles[i]),
            radius: 4.4 * s, width: 0.92 * s,
            arcSweepRad: THREE.MathUtils.degToRad(245),
            colorHex: i < 2 ? colorHex : 0xff9ec7,
            duration: 0.54, spinSpeed: i % 2 === 0 ? 5.2 : -5.2, delay: i * 0.04,
          });
          this.riftLinePool.spawn({
            px: tx, py: 2.1, pz: tz,
            quat: this.computeNeedleQuat(this.tmpVfxDir, angles[i]),
            length: 11.5 * s, aspect: 34, colorHex: i % 2 === 0 ? colorHex : 0xff9ec7,
            glintSize: 0.9, duration: 0.62, delay: i * 0.04,
          });
        }
        this.spawnShockwave({ x: tx, y: 0.14, z: tz }, colorHex, 7.2 * s, 0.44);
        this.spawnFloorScorch({ x: tx, y: 0, z: tz }, 'crater', colorHex, 4.1 * s, yaw);
        this.spawnHitSparks(targetPos, { x: -fx, y: 0.5, z: -fz }, 0xff9ec7, 24, 1.3 * s);
        this.triggerDynamicLight(tx, 2.5, tz, colorHex, 12.0, 0.42);
        break;
      }

      // ======================================================================
      // v8.0 RAIJIN (8 presets: 擎天分叉落雷柱 + 雷鼓震荡波 + 高压电弧牢笼)
      // ======================================================================
      case 'maul_volt_hook': {
        for (let i = 0; i < 3; i++) {
          this.lightningPool.spawn({
            sx: origin.x, sy: origin.y + (i - 1) * 0.35, sz: origin.z,
            ex: tx + rx * (i - 1) * 0.65 * s, ey: atkY + (i - 1) * 0.35 * s, ez: tz + rz * (i - 1) * 0.65 * s,
            colorHex: i === 1 ? 0xfff066 : colorHex,
            segments: 7, forkCount: 1, width: 0.12 * s, jitter: 0.38 * s, duration: 0.24,
          });
        }
        this.spawnShockwave(targetPos, colorHex, 2.8 * s, 0.24, this.tmpVfxDir);
        this.spawnHitSparks(targetPos, { x: -fx, y: 0.4, z: -fz }, 0xfff066, 14, 0.92 * s);
        break;
      }

      case 'maul_arc_cross': {
        // 右电轰雷：天空劈下一道落雷辅助锤击 + 雷环
        this.lightningPool.spawn({
          sx: tx, sy: 8.5, sz: tz,
          ex: tx, ey: 0.2, ez: tz,
          colorHex, segments: 9, forkCount: 2, width: 0.18 * s, jitter: 0.52 * s, duration: 0.28,
        });
        this.spawnShockwave({ x: tx, y: 0.14, z: tz }, colorHex, 3.8 * s, 0.30);
        this.spawnHitSparks(targetPos, { x: 0, y: 0.8, z: 0 }, 0xfff066, 16, 1.0 * s);
        break;
      }

      case 'maul_thunder_clap': {
        // 双锤合雷震：中心 3 道落雷 + 6 向爆裂电弧 + 双层高压雷鼓波
        for (let i = 0; i < 6; i++) {
          const a = (i / 6) * Math.PI * 2 + yaw;
          this.lightningPool.spawn({
            sx: tx, sy: atkY, sz: tz,
            ex: tx + Math.sin(a) * 3.8 * s, ey: 0.25 + (i % 2) * 1.4, ez: tz + Math.cos(a) * 3.8 * s,
            colorHex: i % 2 === 0 ? colorHex : 0xfff066,
            segments: 7, forkCount: 1, width: 0.14 * s, jitter: 0.46 * s, duration: 0.30,
          });
        }
        this.shockConePool.spawn({
          px: tx, py: atkY, pz: tz,
          quat: this.computeForwardQuat(this.tmpVfxDir),
          mode: 'rings_only', length: 3.4 * s, radius: 2.35 * s,
          colorHex, duration: 0.34, showRings: true,
        });
        this.spawnShockwave({ x: tx, y: 0.14, z: tz }, colorHex, 5.4 * s, 0.36);
        this.spawnFloorScorch({ x: tx, y: 0, z: tz }, 'crater', colorHex, 2.8 * s, yaw);
        this.spawnHitSparks(targetPos, { x: 0, y: 1, z: 0 }, 0xfff066, 20, 1.15 * s);
        this.triggerDynamicLight(tx, 1.8, tz, colorHex, 10.2, 0.32);
        break;
      }

      case 'maul_ram_bolts': {
        this.shockConePool.spawn({
          px: origin.x + fx * 0.4, py: origin.y, pz: origin.z + fz * 0.4,
          quat: this.computeForwardQuat(this.tmpVfxDir),
          mode: 'wedge', length: 2.8 * s, radius: 1.55 * s,
          colorHex, duration: 0.26, showRings: true,
        });
        for (let i = 0; i < 3; i++) {
          this.lightningPool.spawn({
            sx: origin.x + rx * (i - 1) * 0.5, sy: origin.y + 0.3, sz: origin.z + rz * (i - 1) * 0.5,
            ex: tx, ey: atkY, ez: tz,
            colorHex, segments: 6, forkCount: 1, width: 0.12 * s, jitter: 0.35 * s, duration: 0.24,
          });
        }
        this.spawnHitSparks(targetPos, { x: -fx, y: 0.3, z: -fz }, 0xfff066, 14, 0.95 * s);
        break;
      }

      case 'maul_faraday_guard': {
        // 雷鼓护体：法拉第高压电笼护壁 + 放射电弧
        this.barrierPool.spawn({
          px: origin.x + fx * 1.25, py: Math.max(1.42, origin.y), pz: origin.z + fz * 1.25,
          quat: this.computeForwardQuat(this.tmpVfxDir),
          mode: 'hex_dome', scale: 2.15 * s, colorHex, duration: 0.40,
        });
        for (let i = 0; i < 3; i++) {
          const a = yaw + (i - 1) * 0.8;
          this.lightningPool.spawn({
            sx: origin.x, sy: origin.y + 0.8, sz: origin.z,
            ex: origin.x + Math.sin(a) * 2.2 * s, ey: 0.2, ez: origin.z + Math.cos(a) * 2.2 * s,
            colorHex: 0xfff066, segments: 6, forkCount: 1, width: 0.10 * s, jitter: 0.35 * s, duration: 0.26,
          });
        }
        this.spawnShockwave({ x: origin.x + fx * 1.4, y: origin.y, z: origin.z + fz * 1.4 }, colorHex, 3.4 * s, 0.26, this.tmpVfxDir);
        break;
      }

      case 'maul_cyclone_bolts': {
        // 旋雷双锤舞：双雷圈 + 6 道环绕闪电鞭
        this.crescentPool.spawn({
          px: origin.x, py: Math.max(1.4, origin.y), pz: origin.z,
          quat: this.computeForwardQuat(this.tmpVfxDir, 0.08),
          radius: 3.4 * s, width: 0.65 * s,
          arcSweepRad: THREE.MathUtils.degToRad(340),
          colorHex, duration: 0.40, spinSpeed: 8.5,
        });
        for (let i = 0; i < 6; i++) {
          const a = (i / 6) * Math.PI * 2 + yaw;
          this.lightningPool.spawn({
            sx: origin.x + Math.sin(a) * 1.2 * s, sy: origin.y + 0.4, sz: origin.z + Math.cos(a) * 1.2 * s,
            ex: origin.x + Math.sin(a + 0.65) * 4.2 * s, ey: 0.3 + (i % 2) * 1.5, ez: origin.z + Math.cos(a + 0.65) * 4.2 * s,
            colorHex: i % 2 === 0 ? colorHex : 0xfff066,
            segments: 7, forkCount: 1, width: 0.13 * s, jitter: 0.44 * s, duration: 0.32,
          });
        }
        this.spawnShockwave({ x: origin.x, y: 0.16, z: origin.z }, colorHex, 5.6 * s, 0.38);
        break;
      }

      case 'maul_sky_thunder': {
        // 天雷轰顶砸：5 道擎天落雷柱环绕目标直劈大地！
        for (let i = 0; i < 5; i++) {
          const a = (i / 5) * Math.PI * 2 + yaw;
          const r = (i === 0 ? 0.2 : 2.35) * s;
          const bx = tx + Math.sin(a) * r;
          const bz = tz + Math.cos(a) * r;
          this.lightningPool.spawn({
            sx: bx, sy: 10.2, sz: bz,
            ex: bx, ey: 0.1, ez: bz,
            colorHex: i % 2 === 0 ? colorHex : 0xfff066,
            segments: 10, forkCount: 2, width: 0.20 * s, jitter: 0.62 * s, duration: 0.42,
          });
        }
        this.spawnShockwave({ x: tx, y: 0.14, z: tz }, colorHex, 6.2 * s, 0.42);
        this.spawnFloorScorch({ x: tx, y: 0, z: tz }, 'crater', colorHex, 3.8 * s, yaw);
        this.spawnMetalDebris({ x: tx, y: 0.3, z: tz }, { x: 0, y: 1, z: 0 }, 14, 0x323b2c);
        this.triggerDynamicLight(tx, 2.2, tz, colorHex, 10.5, 0.36);
        break;
      }

      case 'ult_nine_heavens': {
        // 九霄雷狱终极爆发：8 道九天落雷柱构成高压雷狱牢笼 + 中心超巨雷柱 + 双层雷鼓大波！
        this.lightningPool.spawn({
          sx: tx, sy: 12.0, sz: tz,
          ex: tx, ey: 0.1, ez: tz,
          colorHex: 0xfff066, segments: 12, forkCount: 3, width: 0.34 * s, jitter: 0.72 * s, duration: 0.62,
        });
        for (let i = 0; i < 8; i++) {
          const a = (i / 8) * Math.PI * 2 + yaw;
          const bx = tx + Math.sin(a) * 3.45 * s;
          const bz = tz + Math.cos(a) * 3.45 * s;
          this.lightningPool.spawn({
            sx: bx, sy: 10.5, sz: bz,
            ex: bx, ey: 0.1, ez: bz,
            colorHex: i % 2 === 0 ? colorHex : 0xfff066,
            segments: 10, forkCount: 2, width: 0.20 * s, jitter: 0.58 * s, duration: 0.56,
          });
        }
        this.tmpVfxDir.set(0, 1, 0);
        this.solarHaloPool.spawn({
          px: tx, py: 0.32, pz: tz,
          quat: this.computeForwardQuat(this.tmpVfxDir),
          radius: 4.5 * s, colorHex, showEclipseDisc: false, duration: 0.78,
        });
        this.spawnShockwave({ x: tx, y: 0.14, z: tz }, colorHex, 8.2 * s, 0.48);
        this.spawnShockwave({ x: tx, y: 0.22, z: tz }, 0xfff066, 5.8 * s, 0.36);
        this.spawnFloorScorch({ x: tx, y: 0, z: tz }, 'crater', colorHex, 4.6 * s, yaw);
        this.spawnMetalDebris({ x: tx, y: 0.35, z: tz }, { x: 0, y: 1, z: 0 }, 18, 0x323b2c);
        this.spawnHitSparks(targetPos, { x: 0, y: 1, z: 0 }, 0xfff066, 26, 1.35 * s);
        this.triggerDynamicLight(tx, 3.0, tz, colorHex, 12.5, 0.45);
        break;
      }

      // ======================================================================
      // SHARED / GENERIC (2 presets)
      // ======================================================================
      case 'fist_clash_burst': {
        this.shockConePool.spawn({
          px: midX, py: Math.max(1.4, atkY), pz: midZ,
          quat: this.computeForwardQuat(this.tmpVfxDir),
          mode: 'rings_only', length: 2.8 * s, radius: 1.9 * s,
          colorHex, duration: 0.30, showRings: true,
        });
        this.riftLinePool.spawn({
          px: midX, py: Math.max(1.4, atkY), pz: midZ,
          quat: this.computeForwardQuat(this.tmpVfxDir, 0.78),
          length: 3.1 * s, aspect: 28, colorHex, duration: 0.24,
        });
        this.riftLinePool.spawn({
          px: midX, py: Math.max(1.4, atkY), pz: midZ,
          quat: this.computeForwardQuat(this.tmpVfxDir, -0.78),
          length: 3.1 * s, aspect: 28, colorHex, duration: 0.24,
        });
        for (let i = 0; i < 4; i++) {
          const a = (i / 4) * Math.PI * 2 + 0.4;
          this.lightningPool.spawn({
            sx: midX, sy: Math.max(1.4, atkY), sz: midZ,
            ex: midX + Math.sin(a) * 2.2 * s,
            ey: Math.max(0.6, atkY + Math.cos(a * 1.5) * 1.2 * s),
            ez: midZ + Math.cos(a) * 2.2 * s,
            colorHex, segments: 6, forkCount: 1, width: 0.11 * s, jitter: 0.36 * s, duration: 0.22,
          });
        }
        this.spawnShockwave({ x: midX, y: Math.max(1.4, atkY), z: midZ }, 0xe8f6ff, 4.6 * s, 0.30, this.tmpVfxDir);
        this.spawnHitSparks({ x: midX, y: Math.max(1.4, atkY), z: midZ }, { x: 0, y: 1, z: 0 }, 0xff9224, 16, 1.05 * s);
        break;
      }

      case 'ult_generic_rift': {
        this.crescentPool.spawn({
          px: midX, py: Math.max(1.9, atkY), pz: midZ,
          quat: this.computeForwardQuat(this.tmpVfxDir, 0.42),
          radius: 3.8 * s, width: 0.92 * s,
          arcSweepRad: THREE.MathUtils.degToRad(210),
          colorHex, duration: 0.42, spinSpeed: 3.4,
        });
        this.riftLinePool.spawn({
          px: tx, py: Math.max(1.9, atkY), pz: tz,
          quat: this.computeForwardQuat(this.tmpVfxDir, -0.45),
          length: 8.5 * s, aspect: 38, colorHex, duration: 0.50,
        });
        this.solarHaloPool.spawn({
          px: tx, py: Math.max(2.1, atkY + 0.3), pz: tz,
          quat: this.computeForwardQuat(this.tmpVfxDir),
          radius: 2.9 * s, colorHex, showEclipseDisc: false, duration: 0.72,
        });
        this.spawnShockwave({ x: tx, y: 0.14, z: tz }, colorHex, 6.2 * s, 0.40);
        this.spawnFloorScorch({ x: tx, y: 0, z: tz }, 'crater', colorHex, Math.min(3.6, 3.0 * s), yaw);
        this.spawnHitSparks(targetPos, { x: -fx, y: 0.4, z: -fz }, colorHex, 18, 1.15 * s);
        break;
      }

      default: {
        const _exhaustive: never = preset;
        void _exhaustive;
        break;
      }
    }
  }

  public update(scaledDt: number, backdropDt?: number): void {
    const dt = Math.min(Math.max(scaledDt, 0), 0.1);
    const uiDt = Math.min(Math.max(backdropDt ?? scaledDt, 0), 0.1);
    this.elapsedTime += dt;
    this.backdropTime += uiDt;

    // 1. 拳风撕裂弧带
    for (const trail of this.slashTrails.values()) {
      trail.update(dt);
    }

    // 2. 雨雾水汽/暗烟池 + 实体碎甲池 + 超音速音爆环池 + 空间斩裂池 + 永久焦坑贴花池
    this.smokePool.update(dt);
    this.debrisPool.update(dt);
    this.muzzleRingPool.update(dt);
    this.riftSlashPool.update(dt, this.elapsedTime);
    this.floorScorchPool.update(dt);

    // 2B. v5.5 八大结构化 3D 几何特效池 (H1-H8; 支持必杀定格 realTime 演出时钟)
    this.crescentPool.update(dt, this.elapsedTime, uiDt, this.backdropTime);
    this.shockConePool.update(dt, this.elapsedTime);
    this.barrierPool.update(dt, this.elapsedTime);
    this.craterSpikePool.update(dt, uiDt);
    this.diamondEchoPool.update(dt, this.elapsedTime, uiDt, this.backdropTime);
    this.riftLinePool.update(dt, uiDt);
    this.lightningPool.update(dt, uiDt);
    this.solarHaloPool.update(dt, uiDt);

    // 3. 橘金热熔火星雨 + 晶体碎片 + 爆炸核
    this.sparkPool.update(dt);
    this.shardPool.update(dt);
    this.blastPool.update(dt);

    // 4. 速度残影池
    let afterDirty = false;
    for (let i = 0; i < AFTERIMAGE_CAPACITY; i++) {
      const s = this.afterimageSlots[i];
      if (!s.active) continue;
      afterDirty = true;
      s.age += dt;
      if (s.age >= s.maxAge) {
        s.active = false;
        this.afterimageAlpha[i] = 0;
        this.tmpMat.makeScale(0, 0, 0);
        this.afterimageMesh.setMatrixAt(i, this.tmpMat);
        continue;
      }
      const t = s.age / s.maxAge;
      this.tmpVecA.set(s.px, s.py, s.pz);
      this.tmpEuler.set(s.pitch, s.yaw, 0, 'YXZ');
      this.tmpQuat.setFromEuler(this.tmpEuler);
      const sc = 1.0 + t * 0.04;
      this.tmpScale.set(sc, sc, sc);
      this.tmpMat.compose(this.tmpVecA, this.tmpQuat, this.tmpScale);
      this.afterimageMesh.setMatrixAt(i, this.tmpMat);
      this.afterimageAlpha[i] = Math.pow(Math.max(0, 1 - t), 2.15) * 0.28;
      const ci = i * 3;
      this.afterimageColor[ci] = s.r;
      this.afterimageColor[ci + 1] = s.g;
      this.afterimageColor[ci + 2] = s.b;
    }
    if (afterDirty) {
      this.afterimageMesh.instanceMatrix.needsUpdate = true;
      this.afterimageAlphaAttr.needsUpdate = true;
      this.afterimageColorAttr.needsUpdate = true;
    }

    // 5. 3D 超音速扩散冲击波圆环池
    let shockDirty = false;
    for (let i = 0; i < SHOCKWAVE_CAPACITY; i++) {
      const s = this.shockSlots[i];
      if (!s.active) continue;
      shockDirty = true;
      s.age += s.realTime ? uiDt : dt;
      if (s.age >= s.duration) {
        s.active = false;
        s.realTime = false;
        this.shockAlpha[i] = 0;
        this.tmpMat.makeScale(0, 0, 0);
        this.shockMesh.setMatrixAt(i, this.tmpMat);
        continue;
      }
      const t = s.age / s.duration;
      const eased = 1 - Math.pow(Math.max(0, 1 - t), 3.0);
      const r = Math.max(0.30, eased * s.maxRadius);
      this.tmpScale.set(r, r, r);
      this.tmpMat.compose(s.pos, s.quat, this.tmpScale);
      this.shockMesh.setMatrixAt(i, this.tmpMat);
      this.shockAlpha[i] = Math.pow(Math.max(0, 1 - t), 1.6);
      this.shockProg[i] = eased;
      const ci = i * 3;
      this.shockColor[ci] = s.r;
      this.shockColor[ci + 1] = s.g;
      this.shockColor[ci + 2] = s.b;
    }
    if (shockDirty) {
      this.shockMesh.instanceMatrix.needsUpdate = true;
      this.shockAlphaAttr.needsUpdate = true;
      this.shockColorAttr.needsUpdate = true;
      this.shockProgAttr.needsUpdate = true;
    }

    // 6. 12 组双层高压冲击束池
    for (let i = 0; i < BEAM_CAPACITY; i++) {
      const b = this.beams[i];
      if (!b.active) continue;
      b.age += dt;
      if (b.age >= b.duration) {
        b.active = false;
        b.group.visible = false;
        continue;
      }
      const t = b.age / b.duration;
      const widthEnv = t < 0.12 ? t / 0.12 : Math.pow(Math.max(0, 1 - (t - 0.12) / 0.88), 1.4);
      const curR = Math.max(0.02, b.baseRadius * widthEnv);
      b.cylinder.scale.x = curR;
      b.cylinder.scale.z = curR;
      b.startCap.scale.setScalar(curR * 1.18);
      b.endCap.scale.setScalar(curR * 1.42);
      b.mat.uniforms.uTime.value = this.elapsedTime;
      b.mat.uniforms.uAlpha.value = Math.pow(Math.max(0, 1 - t), 0.90);
      b.capMat.opacity = Math.pow(Math.max(0, 1 - t), 1.20);
    }

    // 7. 压缩拳压飞行能量波池
    for (let i = 0; i < WAVE_CAPACITY; i++) {
      const w = this.waves[i];
      if (!w.active) continue;
      w.age += dt;
      if (w.age >= w.duration) {
        w.active = false;
        w.mesh.visible = false;
        continue;
      }
      const t = w.age / w.duration;
      w.mesh.position.addScaledVector(w.dir, w.speed * dt);
      w.mat.opacity = Math.pow(Math.max(0, 1 - t), 1.35) * 0.78;
    }

    // 8. 4 盏受控动态特效点光源衰减回收
    for (let i = 0; i < LIGHT_POOL_SIZE; i++) {
      const ls = this.lightPool[i];
      if (ls.age >= ls.duration) continue;
      ls.age += dt;
      const t = Math.min(1, ls.age / ls.duration);
      ls.light.intensity = ls.peakIntensity * Math.pow(Math.max(0, 1 - t), 2.0);
    }
  }

  public reset(): void {
    this.backdropTime = 0;
    for (const trail of this.slashTrails.values()) {
      trail.clear();
    }
    this.smokePool.clear();
    this.debrisPool.clear();
    this.muzzleRingPool.clear();
    this.riftSlashPool.clear();
    this.floorScorchPool.clear();
    this.crescentPool.clear();
    this.shockConePool.clear();
    this.barrierPool.clear();
    this.craterSpikePool.clear();
    this.diamondEchoPool.clear();
    this.riftLinePool.clear();
    this.lightningPool.clear();
    this.solarHaloPool.clear();
    this.sparkPool.clear();
    this.shardPool.clear();
    this.blastPool.clear();
    for (const key of this.chargeVisuals.keys()) {
      this.clearChargeEffect(key);
    }

    this.tmpMat.makeScale(0, 0, 0);
    this.projMap.clear();
    for (let i = 0; i < PROJECTILE_CAPACITY; i++) {
      this.projSlots[i].active = false;
      this.projSlots[i].logicId = -1;
      this.projAlpha[i] = 0;
      this.projMesh.setMatrixAt(i, this.tmpMat);
    }
    this.projMesh.instanceMatrix.needsUpdate = true;
    this.projAlphaAttr.needsUpdate = true;

    for (const entry of this.lastAfterimagePos.values()) {
      entry.valid = false;
    }
    for (let i = 0; i < AFTERIMAGE_CAPACITY; i++) {
      this.afterimageSlots[i].active = false;
      this.afterimageAlpha[i] = 0;
      this.afterimageMesh.setMatrixAt(i, this.tmpMat);
    }
    this.afterimageMesh.instanceMatrix.needsUpdate = true;
    this.afterimageAlphaAttr.needsUpdate = true;

    for (let i = 0; i < SHOCKWAVE_CAPACITY; i++) {
      this.shockSlots[i].active = false;
      this.shockSlots[i].realTime = false;
      this.shockAlpha[i] = 0;
      this.shockMesh.setMatrixAt(i, this.tmpMat);
    }
    this.shockMesh.instanceMatrix.needsUpdate = true;
    this.shockAlphaAttr.needsUpdate = true;

    for (const b of this.beams) {
      b.active = false;
      b.group.visible = false;
    }
    for (const w of this.waves) {
      w.active = false;
      w.mesh.visible = false;
    }
    for (const ls of this.lightPool) {
      ls.age = ls.duration;
      ls.light.intensity = 0;
    }
  }

  public dispose(): void {
    for (const trail of this.slashTrails.values()) {
      trail.dispose();
    }
    this.slashTrails.clear();
    this.smokePool.dispose();
    this.debrisPool.dispose();
    this.muzzleRingPool.dispose();
    this.riftSlashPool.dispose();
    this.floorScorchPool.dispose();
    this.crescentPool.dispose();
    this.shockConePool.dispose();
    this.barrierPool.dispose();
    this.craterSpikePool.dispose();
    this.diamondEchoPool.dispose();
    this.riftLinePool.dispose();
    this.lightningPool.dispose();
    this.solarHaloPool.dispose();
    this.sparkPool.dispose();
    this.shardPool.dispose();
    this.blastPool.dispose();

    this.projMesh.geometry.dispose();
    (this.projMesh.material as THREE.Material).dispose();
    this.afterimageMesh.geometry.dispose();
    (this.afterimageMesh.material as THREE.Material).dispose();
    this.shockMesh.geometry.dispose();
    (this.shockMesh.material as THREE.Material).dispose();

    for (const b of this.beams) {
      b.mat.dispose();
      b.capMat.dispose();
    }
    for (const cv of this.chargeVisuals.values()) {
      cv.ringMat.dispose();
    }
    this.chargeVisuals.clear();
    this.lastAfterimagePos.clear();
    for (const w of this.waves) w.mat.dispose();
    for (const g of this.sharedGeos) g.dispose();
    for (const m of this.sharedMats) m.dispose();

    if (this.root.parent) {
      this.root.parent.remove(this.root);
    }
  }
}

export function createVfxManager(scene: THREE.Scene): IVfxManager {
  return new VfxManager(scene);
}
