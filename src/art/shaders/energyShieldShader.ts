/**
 * 能量护盾球着色器 (Energy Shield Sphere Shader — v4.0《IRON CLASH》冷峻铁甲防御力场)
 * - 严格 FrontSide，球心近乎全透，完整展现内部重工机甲的拳脚攻防剪影；
 * - 常规举盾极度克制：仅在轮廓边缘勾勒冷白/电蓝极细六边形能量网格；
 * - 受击瞬间在受击点局部锥区爆发炽金橘火冲击波纹（模拟十吨铁拳轰击防御力场的金铁火花震荡），
 *   绝不蔓延成糊白球体；
 * - 全部 pow 底数严守 max(..., 0.0001)，线性输出严格硬帽 <= 1.52。
 */

import * as THREE from 'three';

const vertexShader = /* glsl */ `
  varying vec3 vLocalPos;
  varying vec3 vLocalNormal;
  varying vec3 vViewNormal;
  varying vec3 vViewPos;

  void main() {
    vLocalPos = position;
    vLocalNormal = length(normal) > 1e-5 ? normalize(normal) : vec3(0.0, 0.0, 1.0);
    vec3 vn = normalMatrix * vLocalNormal;
    vViewNormal = length(vn) > 1e-5 ? normalize(vn) : vec3(0.0, 0.0, 1.0);
    vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
    vViewPos = -mvPos.xyz;
    gl_Position = projectionMatrix * mvPos;
  }
`;

const fragmentShader = /* glsl */ `
  precision highp float;

  uniform float uTime;
  uniform float uOpacity;
  uniform float uShieldIntegrity;
  uniform float uHitFlash;
  uniform float uParryFlash;
  uniform vec3 uHitDir;       // 局部空间归一化受击方向
  uniform vec3 uBaseColor;

  varying vec3 vLocalPos;
  varying vec3 vLocalNormal;
  varying vec3 vViewNormal;
  varying vec3 vViewPos;

  float hexEdge(vec2 p) {
    const vec2 s = vec2(1.0, 1.7320508);
    vec2 a = mod(p, s) - 0.5 * s;
    vec2 b = mod(p - 0.5 * s, s) - 0.5 * s;
    vec2 gv = dot(a, a) < dot(b, b) ? a : b;
    vec2 av = abs(gv);
    return 0.5 - max(dot(av, s * 0.5), av.x);
  }

  float triplanarHex(vec3 p, vec3 n) {
    vec3 w = pow(max(abs(n), vec3(0.0001)), vec3(8.0));
    w /= max(w.x + w.y + w.z, 0.0001);
    // 极细冷峻蜂窝网格线，通透不挡拳脚招式
    float hx = 1.0 - smoothstep(0.011, 0.036, hexEdge(p.yz * 3.8));
    float hy = 1.0 - smoothstep(0.011, 0.036, hexEdge(p.xz * 3.8));
    float hz = 1.0 - smoothstep(0.011, 0.036, hexEdge(p.xy * 3.8));
    return hx * w.x + hy * w.y + hz * w.z;
  }

  void main() {
    if (uOpacity <= 0.005) discard;

    vec3 Nv = length(vViewNormal) > 1e-5 ? normalize(vViewNormal) : vec3(0.0, 0.0, 1.0);
    vec3 Vv = length(vViewPos) > 1e-5 ? normalize(vViewPos) : vec3(0.0, 0.0, 1.0);
    vec3 Nl = length(vLocalNormal) > 1e-5 ? normalize(vLocalNormal) : vec3(0.0, 0.0, 1.0);

    // 紧致菲涅尔边缘轮廓：中心近乎透明，完美凸显机甲格挡身姿
    float ndotv = max(dot(Nv, Vv), 0.0);
    float fresnel = pow(max(1.0 - ndotv, 0.0001), 4.6);
    float fineRim = pow(max(1.0 - ndotv, 0.0001), 7.8);

    // 锐利三向投影极细蜂窝网格
    float hex = triplanarHex(vLocalPos, Nl);

    // 极轻薄冷白高速电流扫纹（仅沿外缘闪动）
    float scan = 0.5 + 0.5 * sin(vLocalPos.y * 22.0 - uTime * 11.0);
    float scanBand = smoothstep(0.88, 0.996, scan) * 0.14;

    // 低护盾完整度警告变色与频闪 (< 30%)
    float lowWarn = 1.0 - smoothstep(0.10, 0.34, uShieldIntegrity);
    float warnBlink = 0.65 + 0.35 * sin(uTime * 24.0);
    // 雨夜楼顶冷峻高通透色温：向冷银青微偏，摆脱霓虹塑料球感
    vec3 coolFieldColor = mix(uBaseColor, vec3(0.76, 0.90, 1.0), 0.32);
    vec3 shieldColor = mix(coolFieldColor, vec3(1.0, 0.28, 0.08), lowWarn * warnBlink);

    // 受击法线周围紧致冲击波锥区：模拟重拳硬撼力场炸出的炽金热浪波纹
    vec3 hitDirN = length(uHitDir) > 0.0001 ? normalize(uHitDir) : vec3(0.0, 0.0, 1.0);
    float hitCos = dot(Nl, hitDirN);
    float hitAngle = acos(clamp(hitCos, -0.9999, 0.9999));
    float localCone = smoothstep(0.84, 0.14, hitAngle);
    float rippleRadius = (1.0 - uHitFlash) * 0.80;
    float hitDelta = (hitAngle - rippleRadius) * 13.0;
    float hitRipple = exp(-(hitDelta * hitDelta)) * uHitFlash * localCone;
    float hitSpot = smoothstep(0.91, 0.997, hitCos) * uHitFlash;

    // 常规格挡极度清澈克制：外缘细轮廓 + 微弱六边形晶格
    float baseField = fresnel * 0.48 + fineRim * 0.38 + hex * (0.032 + fresnel * 0.62) + scanBand * (0.04 + fresnel * 0.32);
    vec3 col = shieldColor * baseField * 0.72;

    // 局部受击点炽金-冷白混合冲击波高光（克制防叠爆白，确保头雕与双拳清晰可读）
    float localImpactHex = hitRipple * (0.36 + hex * 0.95) + hitSpot * (0.28 + hex * 0.42);
    vec3 impactCol = mix(vec3(1.0, 0.68, 0.24), vec3(1.0, 0.94, 0.84), 0.28);
    col += impactCol * localImpactHex * 0.42;

    // 完美弹反炽白金硬朗轮廓闪光（线性上限 <= 1.05）
    if (uParryFlash > 0.005) {
      vec3 parryGold = vec3(1.05, 0.84, 0.28);
      float parryMask = 0.08 + fresnel * 0.72 + fineRim * 0.48 + hex * (0.22 + fresnel * 0.46);
      col = mix(col, parryGold * parryMask, uParryFlash);
    }

    col = min(col, vec3(1.05));
    float finalAlpha = clamp(
      (fresnel * 0.24 + fineRim * 0.16 + hex * (0.04 + fresnel * 0.22) + localImpactHex * 0.30 + uParryFlash * (0.14 + fresnel * 0.28)) * uOpacity,
      0.0,
      0.38
    );
    gl_FragColor = vec4(col * uOpacity, finalAlpha);
  }
`;

export function createEnergyShieldMaterial(baseColorHex: number): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    vertexShader,
    fragmentShader,
    uniforms: {
      uTime: { value: 0 },
      uOpacity: { value: 0 },
      uShieldIntegrity: { value: 1 },
      uHitFlash: { value: 0 },
      uParryFlash: { value: 0 },
      uHitDir: { value: new THREE.Vector3(0, 0, 1) },
      uBaseColor: { value: new THREE.Color(baseColorHex) },
    },
    side: THREE.FrontSide,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
}
