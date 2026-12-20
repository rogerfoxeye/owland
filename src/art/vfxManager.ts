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
import type { IVfxManager, MatchSlot, MechaId, ReadonlyVec3 } from '../types/game';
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
    // 软边有机十二面体细分水汽/尘埃/浓烟团
    const geo = new THREE.DodecahedronGeometry(0.56, 2);
    const posAttr = geo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < posAttr.count; i++) {
      const x = posAttr.getX(i);
      const y = posAttr.getY(i);
      const z = posAttr.getZ(i);
      const bump = 1.0 + 0.13 * Math.sin(x * 7.2 + y * 5.0) * Math.cos(z * 6.5 - y * 4.3);
      posAttr.setXYZ(i, x * bump, y * bump, z * bump);
    }
    geo.computeVertexNormals();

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

          // 软边缘 Fresnel 衰减 + 柔和翻滚云雾噪波
          vec3 sampleP = vLocalPos * 3.1 + vec3(vSeed * 9.3, -vSeed * 5.7, vSeed * 4.1);
          float n = noise3(sampleP) * 0.64 + noise3(sampleP * 2.15 + 3.7) * 0.36;
          float softEdge = pow(max(ndotv, 0.0001), 1.85);
          float billow = smoothstep(0.12, 0.88, softEdge * (0.66 + 0.60 * n));
          if (billow <= 0.006) discard;

          // 阴雨楼顶冷白顶光 + 城市漫反射冷青轮廓光
          vec3 Nw = length(vWorldNormal) > 1e-5 ? normalize(vWorldNormal) : vec3(0.0, 1.0, 0.0);
          float keyLit = clamp(dot(Nw, normalize(vec3(0.45, 0.84, 0.28))) * 0.5 + 0.5, 0.0, 1.0);
          float rimLift = pow(max(1.0 - ndotv, 0.0001), 2.4) * 0.16;
          vec3 smokeCol = vColor * (0.50 + 0.68 * keyLit) * (0.82 + 0.30 * n) + vec3(0.10, 0.14, 0.19) * rimLift;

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

            vec3 charBase = vec3(0.016, 0.020, 0.028) * (0.75 + 0.5 * nFine);
            vec3 col = charBase;

            // 初生 2.8s 内仅限极细裂纹深处透出炽热余温（稳态 <= 1.45，前 0.4s 瞬峰 <= 1.75）
            if (vHeat > 0.005) {
              float thinCrack = pow(max(cracks, 0.0001), 2.0) * smoothstep(0.78, 0.10, r);
              float peakCap = mix(1.45, 1.75, vFlash);
              vec3 molten = mix(vec3(1.38, 0.44, 0.06), vColor * 1.28, 0.38);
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
  private readonly zAxis = new THREE.Vector3(0, 0, 1);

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
  ): void {
    const s = this.shockSlots[this.shockCursor];
    this.shockCursor = (this.shockCursor + 1) % SHOCKWAVE_CAPACITY;

    this.tmpColor.setHex(colorHex);
    s.active = true;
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

  public update(scaledDt: number): void {
    const dt = Math.min(Math.max(scaledDt, 0), 0.1);
    this.elapsedTime += dt;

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
      s.age += dt;
      if (s.age >= s.duration) {
        s.active = false;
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
    for (const trail of this.slashTrails.values()) {
      trail.clear();
    }
    this.smokePool.clear();
    this.debrisPool.clear();
    this.muzzleRingPool.clear();
    this.riftSlashPool.clear();
    this.floorScorchPool.clear();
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
