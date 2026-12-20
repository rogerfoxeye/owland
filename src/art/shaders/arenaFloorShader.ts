/**
 * 雨雾赛博摩天楼顶停机坪地面叠加层 Shader (v4.0 — 1:1 致敬参考片 00:03 垂直俯拍构图)
 * - 彻底废除六边形荧光网格、红蓝脚底圈与花哨彩虹纹理！
 * - 采用 NormalBlending + premultipliedAlpha: true（dst = src.rgb + dst * (1 - src.a)）：
 *   * 暗槽/拼缝/标线/灯带核心走标准预乘 Over 合成（精准遮盖且不洗白底层 2048 PCF 阴影）；
 *   * 双白环柔晕、雨滴水洼高光、空气冲击涟漪走纯预乘发光累加（不抬高 outAlpha），彻底消除脏灰边！
 * - 抗锯齿与防 NaN 铁律：fwidth() 仅作用于连续世界坐标，所有平方用 d*d，pow 底数 max(..., 0.0001)，atan 保护零向量。
 */

import * as THREE from 'three';

export const MAX_FLOOR_IMPACTS = 6;

const vertexShader = /* glsl */ `
  varying vec3 vWorldPos;
  varying vec2 vUv;

  void main() {
    vUv = uv;
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorldPos = wp.xyz;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const fragmentShader = /* glsl */ `
  precision highp float;

  uniform float uTime;
  uniform float uArenaRadius;
  uniform float uStageRadius;
  uniform float uOverdrive;
  uniform float uCollapsing;
  uniform float uUltDim;
  uniform vec2 uP1Pos;
  uniform vec2 uP2Pos;
  uniform vec3 uPrimaryColor;
  uniform vec3 uDangerColor;
  uniform vec4 uImpacts[${MAX_FLOOR_IMPACTS}];      // xy = worldXZ, z = startTime, w = strength
  uniform vec3 uImpactColors[${MAX_FLOOR_IMPACTS}];

  varying vec3 vWorldPos;
  varying vec2 vUv;

  float hash21(vec2 p) {
    p = fract(p * vec2(234.34, 435.345));
    p += dot(p, p + 34.23);
    return fract(p.x * p.y);
  }

  // 标准预乘 Alpha Porter-Duff Over 合成：用于暗槽、标线、实体灯带核心
  void compositeOverPremul(inout vec3 dstCol, inout float dstA, vec3 srcCol, float srcA) {
    float a = clamp(srcA, 0.0, 1.0);
    dstCol = dstCol * (1.0 - a) + srcCol * a;
    dstA = dstA + a * (1.0 - dstA);
  }

  // 湿润混凝土/钢板表面细微雨滴水洼同心波纹 (单层高效评估)
  float rainRippleLayer(vec2 worldXZ, float cellScale, float timeOffset, float pxWorld) {
    vec2 uv = worldXZ * cellScale;
    vec2 id = floor(uv);
    vec2 gv = fract(uv) - 0.5;

    float rnd = hash21(id + timeOffset);
    // 稀疏分布，只在约 42% 格点生成雨滴涟漪，避免密密麻麻发噪
    if (rnd < 0.58) return 0.0;

    float rnd2 = hash21(id * 1.37 + 19.4);
    float rnd3 = hash21(id * 2.13 + 7.1);
    vec2 center = (vec2(rnd2, rnd3) - 0.5) * 0.42;

    float period = 0.95 + rnd * 0.75;
    float phase = fract((uTime + rnd * 6.3) / period);
    float ringR = phase * 0.42;
    float d = length(gv - center);

    float width = max(0.018, pxWorld * cellScale * 1.15);
    float wave = 1.0 - smoothstep(width * 0.4, width * 2.2, abs(d - ringR));
    float wave2 = (1.0 - smoothstep(width * 0.4, width * 2.0, abs(d - max(ringR - 0.085, 0.0)))) * 0.42 * step(0.18, phase);
    float fade = smoothstep(0.0, 0.08, phase) * (1.0 - smoothstep(0.45, 1.0, phase));
    return (wave + wave2) * fade;
  }

  void main() {
    vec2 pos = vWorldPos.xz;
    float dist = length(pos);
    if (dist > uStageRadius) discard;

    // 连续世界坐标像素足迹，杜绝远景摩尔纹与闪动
    float pxWorld = max(length(fwidth(pos)), 0.0025);
    float angle = dist > 0.0001 ? atan(pos.y, pos.x) : 0.0;
    float fadeEdge = 1.0 - smoothstep(uStageRadius - 0.45, uStageRadius, dist);

    // 预乘 Alpha 累加缓冲：outCol 已预乘，outAlpha 仅承载实体遮挡层不透明度
    vec3 outCol = vec3(0.0);
    float outAlpha = 0.0;

    // ------------------------------------------------------------------------
    // 1. 极细停机坪金属伸缩拼缝 & 同心建筑接缝（预乘 Over 合成深灰暗槽）
    // ------------------------------------------------------------------------
    float spokeStep = 0.52359877; // 12 道放射拼缝 (PI/6)
    float nearestSpoke = floor(angle / spokeStep + 0.5) * spokeStep;
    float dSpoke = abs(sin(angle - nearestSpoke)) * dist;
    float seamAA = max(0.016, pxWorld * 1.35);
    float radialSeam = (1.0 - smoothstep(0.014, 0.014 + seamAA, dSpoke)) *
                       smoothstep(2.2, 2.8, dist) *
                       (1.0 - smoothstep(uStageRadius - 0.85, uStageRadius - 0.45, dist));

    float jointA = 1.0 - smoothstep(0.016, 0.016 + seamAA, abs(dist - 4.0));
    float jointB = 1.0 - smoothstep(0.016, 0.016 + seamAA, abs(dist - 10.35));
    float jointC = 1.0 - smoothstep(0.018, 0.018 + seamAA, abs(dist - 16.4));
    float jointMask = max(radialSeam * 0.85, max(jointA * 0.72, max(jointB * 0.82, jointC * 0.78)));

    if (jointMask > 0.001) {
      compositeOverPremul(outCol, outAlpha, vec3(0.008, 0.012, 0.018), jointMask * 0.48);
    }

    // 停机坪外缘极低调停机边界标线（R = 17.55m，细白灰虚实工程标线）
    float edgeMarkDist = abs(dist - (uStageRadius - 0.95));
    float edgeMark = (1.0 - smoothstep(0.032, 0.032 + pxWorld * 1.4, edgeMarkDist)) *
                     smoothstep(-0.35, 0.15, sin(angle * 36.0));
    if (edgeMark > 0.001) {
      compositeOverPremul(outCol, outAlpha, vec3(0.24, 0.30, 0.38), edgeMark * 0.36);
    }

    // ------------------------------------------------------------------------
    // 2. 1:1 还原参考片 00:03 垂直俯拍构图：两条极其干净高级的嵌入式内发光冷白圆环
    //    内环 R = 7.2m，外环 R = 13.5m
    // ------------------------------------------------------------------------
    float dInner = abs(dist - 7.2);
    float dOuter = abs(dist - 13.5);

    // 2a. 嵌入式金属槽暗边（灯带两侧实体压边，预乘 Over 合成）
    float innerGroove = (1.0 - smoothstep(0.11, 0.14 + pxWorld * 1.2, dInner)) *
                        smoothstep(0.055, 0.085, dInner);
    float outerGroove = (1.0 - smoothstep(0.125, 0.155 + pxWorld * 1.2, dOuter)) *
                        smoothstep(0.065, 0.095, dOuter);
    float ringGroove = max(innerGroove, outerGroove);
    if (ringGroove > 0.001) {
      compositeOverPremul(outCol, outAlpha, vec3(0.006, 0.009, 0.015), ringGroove * 0.72);
    }

    // 2b. 锐利嵌入式冷白灯带主体（内环宽 ~0.10m, 外环宽 ~0.12m，预乘 Over 合成）
    float ringAA = max(0.014, pxWorld * 1.35);
    float innerCore = 1.0 - smoothstep(0.052, 0.052 + ringAA, dInner);
    float outerCore = 1.0 - smoothstep(0.062, 0.062 + ringAA, dOuter);
    float ringCore = max(innerCore, outerCore);

    float segGap = 1.0 - (1.0 - smoothstep(0.996, 0.9995, abs(cos(angle * 12.0)))) * 0.35;
    float gentlePulse = 0.96 + 0.04 * sin(uTime * 1.6);

    vec3 ringWhiteCalm = vec3(1.18, 1.32, 1.48);
    vec3 ringWhiteOd   = vec3(1.24, 1.18, 1.28);
    vec3 ringCoreCol = mix(ringWhiteCalm, ringWhiteOd, uOverdrive * 0.45) * gentlePulse;

    if (ringCore > 0.001) {
      float coreMask = ringCore * segGap;
      compositeOverPremul(outCol, outAlpha, ringCoreCol, coreMask * 0.96);
    }

    // 2c. 湿润混凝土水膜对发光圆环的细腻冷白漫射柔晕（纯预乘发光累加，不抬高 outAlpha，彻底零脏灰边！）
    float innerGlowD = dInner * 2.15;
    float outerGlowD = dOuter * 1.85;
    float innerHalo = exp(-(innerGlowD * innerGlowD)) * 0.30;
    float outerHalo = exp(-(outerGlowD * outerGlowD)) * 0.32;
    float ringHalo = max(innerHalo, outerHalo);
    vec3 ringHaloCol = mix(vec3(0.42, 0.56, 0.72), vec3(0.46, 0.44, 0.54), uOverdrive * 0.45);
    outCol += ringHaloCol * ringHalo * gentlePulse;

    // ------------------------------------------------------------------------
    // 3. 细微雨滴打湿水洼波纹高光（纯预乘发光累加，清冽通透绝不发灰）
    // ------------------------------------------------------------------------
    float distAtten = 1.0 - smoothstep(14.0, uStageRadius, dist);
    float r1 = rainRippleLayer(pos, 0.88, 1.0, pxWorld);
    float r2 = rainRippleLayer(pos + vec2(3.7, -2.1), 1.32, 17.0, pxWorld);
    float rainRipples = clamp((r1 + r2 * 0.72) * distAtten, 0.0, 1.0);
    if (rainRipples > 0.001) {
      outCol += vec3(0.32, 0.42, 0.56) * (rainRipples * 0.24);
    }

    // ------------------------------------------------------------------------
    // 4. 终局缩圈边界警示线（仅 uCollapsing > 0.05 时浮现，发光累加零灰边）
    // ------------------------------------------------------------------------
    if (uCollapsing > 0.05) {
      float bDelta = dist - uArenaRadius;
      float bLine = 1.0 - smoothstep(0.042, 0.042 + pxWorld * 1.6, abs(bDelta));
      float bGlowD = bDelta * 2.4;
      float bGlow = exp(-(bGlowD * bGlowD)) * 0.30;
      vec3 warnCol = mix(vec3(1.15, 0.42, 0.18), uDangerColor * 1.25, 0.65);
      outCol += warnCol * uCollapsing * (bLine * 0.90 + bGlow);
    }

    // ------------------------------------------------------------------------
    // 5. 重拳砸地扩散淡白空气冲击涟漪（纯预乘发光累加，通透清冽零脏灰边！）
    // ------------------------------------------------------------------------
    for (int i = 0; i < ${MAX_FLOOR_IMPACTS}; i++) {
      vec4 imp = uImpacts[i];
      if (imp.w > 0.001) {
        float age = uTime - imp.z;
        if (age >= 0.0 && age < 1.15) {
          float dImp = length(pos - imp.xy);
          float life = 1.0 - age / 1.15;
          float life2 = life * life;

          float mainR = 0.45 + age * 14.5;
          float secR = 0.25 + age * 10.2;
          float dMain = (dImp - mainR) * 2.9;
          float dSoft = (dImp - mainR) * 1.15;
          float dSec  = (dImp - secR) * 4.2;

          float mainRing = exp(-(dMain * dMain));
          float mistBand = exp(-(dSoft * dSoft)) * 0.32;
          float secRing  = exp(-(dSec * dSec)) * 0.40;

          vec3 airWhite = vec3(0.96, 1.02, 1.12);
          vec3 rippleCol = mix(airWhite, uImpactColors[i] * 0.85 + vec3(0.35), 0.15);
          float energy = (mainRing * 0.82 + mistBand + secRing) * life2 * min(imp.w, 1.35);

          // 直接预乘发光累加（不抬高 outAlpha），冲波外缘零脏灰！
          outCol += rippleCol * energy;
        }
      }
    }

    // 统一按预乘 Alpha 语义收口（dimFactor 压暗发光与实色，fadeEdge 同时衰减 rgb 与 a）
    float dimFactor = 1.0 - uUltDim * 0.55;
    outCol *= dimFactor * fadeEdge;
    outAlpha *= fadeEdge;

    float maxEnergy = max(outCol.r, max(outCol.g, outCol.b));
    if (outAlpha <= 0.002 && maxEnergy <= 0.002) discard;
    gl_FragColor = vec4(outCol, clamp(outAlpha, 0.0, 0.98));
  }
`;

export function createArenaFloorOverlayMaterial(stageRadius: number): THREE.ShaderMaterial {
  const impacts: THREE.Vector4[] = [];
  const impactColors: THREE.Color[] = [];
  for (let i = 0; i < MAX_FLOOR_IMPACTS; i++) {
    impacts.push(new THREE.Vector4(0, 0, -99, 0));
    impactColors.push(new THREE.Color(0xdce8f8));
  }

  return new THREE.ShaderMaterial({
    vertexShader,
    fragmentShader,
    uniforms: {
      uTime: { value: 0 },
      uArenaRadius: { value: 18.5 },
      uStageRadius: { value: stageRadius },
      uOverdrive: { value: 0 },
      uCollapsing: { value: 0 },
      uUltDim: { value: 0 },
      uP1Pos: { value: new THREE.Vector2(-11, 0) },
      uP2Pos: { value: new THREE.Vector2(11, 0) },
      uPrimaryColor: { value: new THREE.Color(0xdce8f8) },
      uDangerColor: { value: new THREE.Color(0xd9383a) },
      uImpacts: { value: impacts },
      uImpactColors: { value: impactColors },
    },
    transparent: true,
    premultipliedAlpha: true,
    depthWrite: false,
    blending: THREE.NormalBlending,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });
}
