/**
 * 高压冲击光束着色器 & 单拳蓄能电浆电弧光环着色器 (v4.0《IRON CLASH // 赛博楼顶机甲对拳》)
 * 1. createBeamMaterial：高反差超音速电离冲击束（外层紧致高压电弧鞘 + 中轴极细炽白电离芯，线性上限 <= 2.15）；
 * 2. createChargeRingMaterial：紧贴单拳的电浆紫 / 炽金电流脉冲环与狂躁跳动锯齿电弧（复刻参考片 00:17 单拳蓄满紫电冲拳！），
 *    告别巨大魔法阵圆盘，紧致、锐利、高电压感；
 * 3. 全部 pow 底数严守 max(..., 0.0001)，零 WebGL NaN 风险。
 */

import * as THREE from 'three';

const beamVertexShader = /* glsl */ `
  varying vec2 vUv;
  varying vec3 vViewNormal;
  varying vec3 vViewDir;

  void main() {
    vUv = uv;
    vec3 vn = normalMatrix * normal;
    vViewNormal = length(vn) > 1e-5 ? normalize(vn) : vec3(0.0, 0.0, 1.0);
    vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
    vec3 vd = -mvPos.xyz;
    vViewDir = length(vd) > 1e-5 ? normalize(vd) : vec3(0.0, 0.0, 1.0);
    gl_Position = projectionMatrix * mvPos;
  }
`;

const beamFragmentShader = /* glsl */ `
  precision highp float;

  uniform float uTime;
  uniform float uAlpha;
  uniform float uPulseSpeed;
  uniform vec3 uCoreColor;
  uniform vec3 uOuterColor;

  varying vec2 vUv;
  varying vec3 vViewNormal;
  varying vec3 vViewDir;

  float hash(vec2 p) {
    return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
  }

  float noise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    float a = hash(i);
    float b = hash(i + vec2(1.0, 0.0));
    float c = hash(i + vec2(0.0, 1.0));
    float d = hash(i + vec2(1.0, 1.0));
    return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
  }

  float fbm(vec2 p) {
    float v = 0.0;
    float a = 0.5;
    for (int i = 0; i < 3; i++) {
      v += a * noise(p);
      p *= 2.05;
      a *= 0.5;
    }
    return v;
  }

  void main() {
    if (uAlpha <= 0.004) discard;

    // 视图空间法线衰减：紧致外层电弧鞘 -> 中心极细白热细芯
    vec3 vn = length(vViewNormal) > 1e-5 ? normalize(vViewNormal) : vec3(0.0, 0.0, 1.0);
    vec3 vd = length(vViewDir) > 1e-5 ? normalize(vViewDir) : vec3(0.0, 0.0, 1.0);
    float edge = clamp(abs(dot(vn, vd)), 0.0, 1.0);
    float softEdge = pow(max(edge, 0.0001), 1.48);

    // 轴向高速电离流动噪声 + 高压脉冲抖动
    float twist = sin(vUv.y * 14.0 - uTime * (uPulseSpeed * 0.95)) * 0.16;
    vec2 flowUv1 = vec2(vUv.x * 5.0 + twist, vUv.y * 10.5 - uTime * uPulseSpeed);
    vec2 flowUv2 = vec2(vUv.x * 12.0 + 1.7 - twist * 1.5, vUv.y * 18.0 - uTime * (uPulseSpeed * 1.9));
    float n1 = fbm(flowUv1);
    float n2 = noise(flowUv2);
    float plasma = clamp(0.38 + n1 * 0.68 + n2 * 0.30, 0.0, 1.35);

    // 外层高速螺旋高压电弧丝
    float spiralA = vUv.x * 12.5663706 + vUv.y * 16.0 - uTime * (uPulseSpeed * 1.55);
    float spiralB = vUv.x * 18.8495559 - vUv.y * 20.0 - uTime * (uPulseSpeed * 2.10);
    float helixA = pow(max(0.5 + 0.5 * sin(spiralA + n2 * 1.4), 0.0001), 6.0);
    float helixB = pow(max(0.5 + 0.5 * sin(spiralB - n1 * 1.6), 0.0001), 7.0);
    float outerBand = smoothstep(0.08, 0.42, edge) * (1.0 - smoothstep(0.60, 0.86, edge));
    float helixFilament = (helixA * 0.72 + helixB * 0.48) * outerBand;

    // 首尾极短平滑过渡
    float endFade = smoothstep(0.0, 0.025, vUv.y) * smoothstep(1.0, 0.975, vUv.y);

    // 高饱和深色电离外鞘 + 锐利中心炽白芯
    vec3 deepSaturatedEdge = uOuterColor * uOuterColor * 0.88;
    vec3 midPlasma = uOuterColor * (0.74 + 0.54 * plasma);
    float midMask = smoothstep(0.18, 0.64, edge);
    vec3 outerSheath = mix(deepSaturatedEdge, midPlasma, midMask) + uOuterColor * helixFilament * 1.32;

    float coreMask = pow(max(edge, 0.0001), 7.8);
    float coreHalo = pow(max(edge, 0.0001), 3.6) * (1.0 - coreMask);
    vec3 col = outerSheath * (1.0 - coreMask * 0.68) + uOuterColor * coreHalo * 0.64 + uCoreColor * coreMask * 2.12;

    // 严格线性上限 <= 2.15，精准触发手术刀级 Bloom 而不糊白雨夜楼顶
    col = min(col, vec3(2.15));
    float alpha = clamp((softEdge * (0.68 + 0.34 * plasma) + helixFilament * 0.45) * endFade * uAlpha, 0.0, 1.0);

    gl_FragColor = vec4(col * alpha, alpha);
  }
`;

export function createBeamMaterial(outerHex: number, coreHex = 0xffffff): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    vertexShader: beamVertexShader,
    fragmentShader: beamFragmentShader,
    uniforms: {
      uTime: { value: 0 },
      uAlpha: { value: 0 },
      uPulseSpeed: { value: 15.0 },
      uCoreColor: { value: new THREE.Color(coreHex) },
      uOuterColor: { value: new THREE.Color(outerHex) },
    },
    side: THREE.DoubleSide,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
}

// ----------------------------------------------------------------------------
// 单拳蓄能紧致电浆脉冲环与狂躁电弧 Shader (复刻参考片 00:17 单拳蓄满紫电 / 炽金冲拳)
// ----------------------------------------------------------------------------

const chargeRingVertexShader = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const chargeRingFragmentShader = /* glsl */ `
  precision highp float;

  uniform float uTime;
  uniform float uCharge;
  uniform vec3 uColor;

  varying vec2 vUv;

  float hash12(vec2 p) {
    return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
  }

  float noise1d(float x) {
    float i = floor(x);
    float f = fract(x);
    f = f * f * (3.0 - 2.0 * f);
    return mix(hash12(vec2(i, 1.7)), hash12(vec2(i + 1.0, 1.7)), f);
  }

  void main() {
    if (uCharge <= 0.01) discard;
    vec2 p = vUv * 2.0 - 1.0;
    float r = length(p);
    if (r > 1.0) discard;

    float ang = r > 1e-4 ? atan(p.y, p.x) : 0.0;
    // 高频时间步进产生真实高压电流闪烁跳动感
    float flickerT = floor(uTime * 28.0);
    float pulseJitter = 0.84 + 0.16 * sin(uTime * 42.0);

    // 1. 紧致高速向拳心收缩的高压电流脉冲环（带锯齿电弧扰动）
    float arcNoiseA = (noise1d(ang * 4.5 + uTime * 19.0) - 0.5) * 0.16;
    float arcNoiseB = (noise1d(ang * 9.0 - uTime * 27.0 + flickerT * 1.3) - 0.5) * 0.10;
    float ringR1 = mix(0.84, 0.44, uCharge) + arcNoiseA;
    float dRing1 = (r - ringR1) * 22.0;
    float ring1 = exp(-(dRing1 * dRing1)) * (0.45 + 0.55 * smoothstep(-0.1, 0.5, sin(ang * 3.0 + uTime * 15.0)));

    // 2. 紧贴拳锋表面的内圈高能电离丝
    float ringR2 = 0.28 + arcNoiseB * 0.85;
    float dRing2 = (r - ringR2) * 26.0;
    float ring2 = exp(-(dRing2 * dRing2)) * (0.50 + 0.50 * smoothstep(-0.2, 0.4, sin(ang * 5.0 - uTime * 21.0)));

    // 3. 3 道向外甩出的狂躁锯齿电流闪电丝 (Crackling Lightning Tendrils)
    float boltWaveA = abs(sin(ang * 3.0 + r * 7.5 - uTime * 24.0 + arcNoiseA * 10.0));
    float boltWaveB = abs(sin(ang * 5.0 - r * 9.0 + uTime * 31.0 + arcNoiseB * 12.0));
    float radialMask = smoothstep(0.14, 0.34, r) * smoothstep(0.96, 0.42, r);
    float bolts = (
      pow(max(1.0 - boltWaveA, 0.0001), 11.0) * 1.15 +
      pow(max(1.0 - boltWaveB, 0.0001), 13.0) * 0.85
    ) * radialMask * (0.45 + 0.55 * uCharge);

    // 4. 拳心紧致白热高能聚点（半径克制，只照亮单拳绝不盖全身）
    float core = exp(-r * r * (22.0 - uCharge * 7.0)) * (0.48 + uCharge * 1.18);

    vec3 hotCoreTint = mix(uColor, vec3(1.0, 0.96, 1.0), 0.62);
    vec3 col =
      uColor * (ring1 * 1.35 + ring2 * 1.15 + bolts * 1.42) +
      hotCoreTint * (core * 1.38 + bolts * 0.65);

    col = min(col * pulseJitter, vec3(2.05));
    float energy = (ring1 + ring2 * 0.85 + bolts + core * 0.92) * uCharge;
    float alpha = clamp(energy * smoothstep(1.0, 0.82, r), 0.0, 0.92);
    if (alpha <= 0.006) discard;

    gl_FragColor = vec4(col * uCharge, alpha);
  }
`;

export function createChargeRingMaterial(colorHex: number): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    vertexShader: chargeRingVertexShader,
    fragmentShader: chargeRingFragmentShader,
    uniforms: {
      uTime: { value: 0 },
      uCharge: { value: 0 },
      uColor: { value: new THREE.Color(colorHex) },
    },
    side: THREE.DoubleSide,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
}
