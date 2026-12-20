/**
 * 雨雾楼顶停机坪兼容警戒幕着色器 (v4.0)
 * - 100% 保持 createHoloPillarMaterial & createArenaWallMaterial 导出签名向后兼容；
 * - 常规对拳期停机坪为纯粹开放式雨雾摩天楼顶，边界光幕完全静默透明（绝不遮挡城市天际线）；
 * - 仅在终局缩圈阶段 (uCollapsing > 0.05) 才渲染低矮克制的半透明防越界气帘；
 * - 严格防 D3D11 NaN：pow 底数 max(..., 0.0001)，平方用 d * d。
 */

import * as THREE from 'three';

const pillarVertexShader = /* glsl */ `
  varying vec3 vWorldPos;
  varying vec2 vUv;
  varying vec3 vViewNormal;
  varying vec3 vViewDir;

  void main() {
    vUv = uv;
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorldPos = wp.xyz;
    vViewNormal = normalize(normalMatrix * normal);
    vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
    vViewDir = normalize(-mvPos.xyz);
    gl_Position = projectionMatrix * mvPos;
  }
`;

const pillarFragmentShader = /* glsl */ `
  precision highp float;

  uniform float uTime;
  uniform float uDissolve;
  uniform float uOverdrive;
  uniform float uHitFlash;
  uniform vec3 uHitPos;
  uniform vec3 uHitColor;
  uniform vec3 uBaseColor;

  varying vec3 vWorldPos;
  varying vec2 vUv;
  varying vec3 vViewNormal;
  varying vec3 vViewDir;

  void main() {
    if (uDissolve >= 0.995) discard;
    float ndotv = abs(dot(normalize(vViewNormal), normalize(vViewDir)));
    float fresnel = pow(max(1.0 - clamp(ndotv, 0.0, 1.0), 0.0001), 2.4);

    float hitDist = length(vWorldPos - uHitPos);
    float hitDelta = (hitDist - (1.0 - uHitFlash) * 1.8) * 3.5;
    float hitWave = exp(-(hitDelta * hitDelta)) * uHitFlash;

    float scan = 0.5 + 0.5 * sin(vUv.y * 28.0 - uTime * 4.0);
    vec3 baseCol = mix(uBaseColor, vec3(0.88, 0.28, 0.22), uOverdrive * 0.5);
    vec3 col = baseCol * (0.12 + fresnel * 0.55 + scan * 0.14) + uHitColor * hitWave * 1.1;
    float alpha = clamp((0.08 + fresnel * 0.32 + hitWave * 0.55) * (1.0 - uDissolve), 0.0, 0.62);
    gl_FragColor = vec4(col, alpha);
  }
`;

export function createHoloPillarMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    vertexShader: pillarVertexShader,
    fragmentShader: pillarFragmentShader,
    uniforms: {
      uTime: { value: 0 },
      uDissolve: { value: 0 },
      uOverdrive: { value: 0 },
      uHitFlash: { value: 0 },
      uHitPos: { value: new THREE.Vector3() },
      uHitColor: { value: new THREE.Color(0xd8ecff) },
      uBaseColor: { value: new THREE.Color(0x94b8d8) },
    },
    side: THREE.DoubleSide,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
}

// ----------------------------------------------------------------------------
// 终局缩圈低矮克制警戒幕 Shader（非缩圈阶段完全隐形，还楼顶极净视野）
// ----------------------------------------------------------------------------

const wallVertexShader = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const wallFragmentShader = /* glsl */ `
  precision highp float;

  uniform float uTime;
  uniform float uOverdrive;
  uniform float uCollapsing;
  uniform float uUltDim;

  varying vec2 vUv;

  void main() {
    // 非缩圈期间彻底隐形，保持开放式摩天楼顶停机坪电影构图
    if (uCollapsing <= 0.02) discard;

    float heightFade = pow(max(1.0 - vUv.y, 0.0001), 2.4);
    float baseLine = smoothstep(0.09, 0.0, vUv.y);
    float scanY = smoothstep(0.62, 1.0, 0.5 + 0.5 * sin(vUv.y * 20.0 - uTime * 6.5));
    float stripe = smoothstep(0.35, 0.88, sin(vUv.x * 120.0 + vUv.y * 8.0 - uTime * 4.2));

    vec3 warnCol = mix(vec3(0.85, 0.36, 0.24), vec3(1.0, 0.20, 0.22), 0.55 + 0.45 * uOverdrive);
    float pattern = baseLine * 0.95 + heightFade * (0.14 + stripe * 0.28 + scanY * 0.22);
    float vis = uCollapsing * (1.0 - uUltDim * 0.58);

    vec3 outCol = warnCol * pattern * 0.72 * vis;
    float alpha = clamp(pattern * 0.34 * vis, 0.0, 0.45);
    gl_FragColor = vec4(outCol, alpha);
  }
`;

export function createArenaWallMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    vertexShader: wallVertexShader,
    fragmentShader: wallFragmentShader,
    uniforms: {
      uTime: { value: 0 },
      uOverdrive: { value: 0 },
      uCollapsing: { value: 0 },
      uUltDim: { value: 0 },
    },
    side: THREE.DoubleSide,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
}
