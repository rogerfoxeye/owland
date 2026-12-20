/**
 * 雨雾赛博摩天楼冷灰蓝阴雨天穹着色器 (SkyDome Shader — v4.0)
 * - 告别死黑外太空与星空：1:1 还原冷雨雾赛博摩天楼顶的阴云冷灰蓝天幕
 *   (线性空间精确映射天顶 #1b2430 -> 中高空阴云 #303e4f -> 地平雨雾 #4b5d72)；
 * - 下半球延伸为百米高空城市峡谷深雾 (#121923) 与极微弱的楼谷城市霓虹漫射雾晕；
 * - 强制 fog: false, depthWrite: false, depthTest: true, side: BackSide, renderOrder = -100；
 * - 严格防 D3D11 NaN：所有 pow 底数 max(..., 0.0001)，平方用 d * d，零 atan 奇点。
 */

import * as THREE from 'three';

const vertexShader = /* glsl */ `
  varying vec3 vWorldDir;

  void main() {
    vWorldDir = normalize(position);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const fragmentShader = /* glsl */ `
  precision highp float;

  uniform float uTime;
  uniform float uOverdrive;
  uniform float uUltDim;

  varying vec3 vWorldDir;

  float hash31(vec3 p) {
    p = fract(p * vec3(443.8975, 397.2973, 491.1871));
    p += dot(p, p.yzx + 19.19);
    return fract((p.x + p.y) * p.z);
  }

  float noise3(vec3 p) {
    vec3 i = floor(p);
    vec3 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    float n000 = hash31(i + vec3(0.0, 0.0, 0.0));
    float n100 = hash31(i + vec3(1.0, 0.0, 0.0));
    float n010 = hash31(i + vec3(0.0, 1.0, 0.0));
    float n110 = hash31(i + vec3(1.0, 1.0, 0.0));
    float n001 = hash31(i + vec3(0.0, 0.0, 1.0));
    float n101 = hash31(i + vec3(1.0, 0.0, 1.0));
    float n011 = hash31(i + vec3(0.0, 1.0, 1.0));
    float n111 = hash31(i + vec3(1.0, 1.0, 1.0));
    float nx00 = mix(n000, n100, f.x);
    float nx10 = mix(n010, n110, f.x);
    float nx01 = mix(n001, n101, f.x);
    float nx11 = mix(n011, n111, f.x);
    float nxy0 = mix(nx00, nx10, f.y);
    float nxy1 = mix(nx01, nx11, f.y);
    return mix(nxy0, nxy1, f.z);
  }

  float fbmClouds(vec3 p) {
    float v = 0.0;
    float amp = 0.54;
    for (int i = 0; i < 3; i++) {
      v += noise3(p) * amp;
      p = p * 2.08 + vec3(7.3, -2.1, 4.7);
      amp *= 0.48;
    }
    return v;
  }

  void main() {
    vec3 dir = normalize(vWorldDir);
    float y = dir.y;

    // 1. 阴雨赛博冷灰蓝基础天幕梯度 (线性空间对应 #1b2430 -> #303e4f -> #4b5d72)
    // 在此中暗冷灰蓝背景下，黑金机甲暗影与珍珠白机甲高光同时保持极致清晰剪影分离
    vec3 zenithCalm  = vec3(0.012, 0.020, 0.032);  // ~ #1b2430 高空阴沉冷灰蓝
    vec3 midCalm     = vec3(0.032, 0.050, 0.078);  // ~ #303e4f 中层雨云冷蓝灰
    vec3 horizonCalm = vec3(0.072, 0.110, 0.165);  // ~ #4b5d72 城市雨雾地平散射带
    vec3 canyonCalm  = vec3(0.019, 0.032, 0.054);  // 贴近雾色 FogExp2(0x283546)，让摩天楼塔身无痕融进雾谷

    // Overdrive 雷暴压沉态（冷暗暴风雨钢蓝，零荧光粉）
    vec3 zenithOd  = vec3(0.007, 0.011, 0.020);
    vec3 midOd     = vec3(0.019, 0.028, 0.048);
    vec3 horizonOd = vec3(0.048, 0.064, 0.098);
    vec3 canyonOd  = vec3(0.012, 0.019, 0.033);

    vec3 zenithCol  = mix(zenithCalm, zenithOd, uOverdrive);
    vec3 midCol     = mix(midCalm, midOd, uOverdrive);
    vec3 horizonCol = mix(horizonCalm, horizonOd, uOverdrive);
    vec3 canyonCol  = mix(canyonCalm, canyonOd, uOverdrive);

    vec3 col;
    if (y >= 0.0) {
      float tMid = smoothstep(0.0, 0.32, y);
      float tTop = smoothstep(0.22, 0.84, y);
      col = mix(horizonCol, mix(midCol, zenithCol, tTop), tMid);
    } else {
      col = mix(horizonCol, canyonCol, smoothstep(0.0, -0.42, y));
    }

    // 2. 低空滚涌阴雨云层（风向沿 +X/-Z 缓慢平流，增强阴天湿冷实拍层次）
    float cloudMask = smoothstep(-0.02, 0.18, y) * (1.0 - smoothstep(0.75, 1.0, y) * 0.35);
    vec3 cloudSample = vec3(dir.x * 2.4 + uTime * 0.012, dir.y * 5.2, dir.z * 2.4 - uTime * 0.009);
    float c1 = fbmClouds(cloudSample);
    float c2 = noise3(cloudSample * 2.1 - vec3(uTime * 0.018, 0.0, uTime * 0.011));
    float cloudDensity = smoothstep(0.32, 0.82, c1 * 0.72 + c2 * 0.28);

    // 阴云暗腹与穿云冷白天光缝隙（对标主光方向 (0.56, 0.66, 0.49)）
    vec3 skyBreakDir = normalize(vec3(0.56, 0.66, 0.49));
    float breakGlow = pow(max(dot(dir, skyBreakDir) * 0.5 + 0.5, 0.0001), 4.2);
    vec3 cloudShadowCol = mix(vec3(0.011, 0.018, 0.030), vec3(0.007, 0.010, 0.018), uOverdrive);
    vec3 cloudLightCol  = mix(vec3(0.095, 0.132, 0.185), vec3(0.062, 0.084, 0.120), uOverdrive);

    col = mix(col, mix(cloudShadowCol, cloudLightCol, 0.35 + 0.65 * breakGlow), cloudDensity * cloudMask * 0.62);
    // 穿云阴天柔光漫射（不刺眼、严格低于 Bloom 阈值）
    col += vec3(0.055, 0.072, 0.098) * breakGlow * smoothstep(0.02, 0.45, y) * (1.0 - uOverdrive * 0.35);

    // 3. 远景赛博都市雨雾地平漫射（呼应楼群霓虹广告的极柔和冷青/暖橙天际雾晕）
    float hBandDelta = (y + 0.015) * 9.5;
    float horizonFogBand = exp(-(hBandDelta * hBandDelta));
    float horizLen = length(dir.xz);
    vec2 horizDir = horizLen > 0.0001 ? dir.xz / max(horizLen, 0.0001) : vec2(0.0, -1.0);
    float warmAzimuth = smoothstep(-0.2, 0.9, dot(horizDir, normalize(vec2(0.45, -0.89))));
    float coolAzimuth = smoothstep(-0.2, 0.9, dot(horizDir, normalize(vec2(-0.78, -0.62))));

    vec3 cityMistTint =
      vec3(0.042, 0.068, 0.105) * 0.65 +
      vec3(0.055, 0.022, 0.032) * warmAzimuth * 0.38 +
      vec3(0.018, 0.046, 0.078) * coolAzimuth * 0.38;
    // Overdrive 时地平雨雾增添一丝极克制雷暴暗红张力
    cityMistTint = mix(cityMistTint, vec3(0.062, 0.018, 0.024), uOverdrive * 0.42);
    col += cityMistTint * horizonFogBand;

    // 4. 必杀启动定格背景柔压暗，让机甲主角成为绝对焦点
    col *= (1.0 - uUltDim * 0.48);

    gl_FragColor = vec4(col, 1.0);
  }
`;

export function createSkyDomeMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    vertexShader,
    fragmentShader,
    uniforms: {
      uTime: { value: 0 },
      uOverdrive: { value: 0 },
      uUltDim: { value: 0 },
    },
    side: THREE.BackSide,
    depthWrite: false,
    depthTest: true,
    fog: false,
  });
}
