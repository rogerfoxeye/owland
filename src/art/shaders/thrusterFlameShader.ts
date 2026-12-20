/**
 * v4.0 极度克制肩胛/脚跟微喷口流线气焰着色器 (Micro Thruster Jet Shader)
 * - `uThrust` 平时恒为 0.0（完全不可见，`discard` 零像素绘制）；
 * - 仅在高速冲刺 / 凌空纵跃 / 爆裂冲拳瞬间短暂拉出极细流线气焰；
 * - 最终线性颜色严格硬帽 `col = min(col, vec3(1.38))` (<= 1.4)，高饱和紫电 / 炽金，彻底告别“白棉花团”！
 */

import * as THREE from 'three';

const vertexShader = /* glsl */ `
  uniform float uTime;
  uniform float uThrust;

  varying vec2 vUv;
  varying float vAlong;     // 0.0 = 微喷口根部, 1.0 = 气焰尖端
  varying vec3 vViewNormal;
  varying vec3 vViewDir;

  void main() {
    vUv = uv;
    float along = clamp(1.0 - uv.y, 0.0, 1.0);
    vAlong = along;

    // uThrust ∈ [0, 1.4]，平时 0.0 零长度；冲刺/高跃瞬间拉出纤细流线喷流
    float tNorm = clamp(uThrust / 1.4, 0.0, 1.0);
    float lenScale = mix(0.02, 1.32, pow(max(tNorm, 0.0001), 0.78));
    float flutter = 1.0 + sin(uTime * 54.0 - along * 20.0) * 0.045 * along * tNorm;
    float radialScale = mix(0.45, 0.92, tNorm) * flutter;

    vec3 displaced = vec3(
      position.x * radialScale,
      position.y * lenScale,
      position.z * radialScale
    );

    vViewNormal = normalize(normalMatrix * normal);
    vec4 mvPos = modelViewMatrix * vec4(displaced, 1.0);
    vViewDir = normalize(-mvPos.xyz);
    gl_Position = projectionMatrix * mvPos;
  }
`;

const fragmentShader = /* glsl */ `
  precision highp float;

  uniform float uTime;
  uniform float uThrust;
  uniform vec3 uCoreColor;
  uniform vec3 uEdgeColor;

  varying vec2 vUv;
  varying float vAlong;
  varying vec3 vViewNormal;
  varying vec3 vViewDir;

  float hash(vec2 p) {
    return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
  }

  float noise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x),
      mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x),
      f.y
    );
  }

  void main() {
    // 平时 uThrust == 0.0 时完全不可见
    if (uThrust <= 0.015) discard;

    float edge = clamp(abs(dot(normalize(vViewNormal), normalize(vViewDir))), 0.0, 1.0);
    float rimSharp = pow(max(edge, 0.0001), 1.65);

    // 紧致微喷口马赫波纹
    float machWave = 0.5 + 0.5 * sin(vAlong * 26.0 - uTime * 46.0);
    float machDiamond = pow(max(machWave, 0.0001), 3.2) * (1.0 - vAlong * 0.62) * smoothstep(0.04, 0.18, vAlong);

    // 尾部细微流线撕裂消散
    float n = noise(vec2(vUv.x * 6.0, vAlong * 8.0 - uTime * 32.0));
    float tailFade = smoothstep(1.0, 0.08, vAlong + (n - 0.5) * 0.20 * vAlong);
    float rootGlow = exp(-vAlong * 6.2);

    float needleCore = smoothstep(0.24, 0.0, vAlong) * pow(max(edge, 0.0001), 3.8);
    float coreWeight = clamp(needleCore * 0.88 + machDiamond * 0.42 * pow(max(edge, 0.0001), 2.8), 0.0, 1.0);

    float tNorm = clamp(uThrust / 1.4, 0.0, 1.0);
    float thrustGain = tNorm * 1.15;
    float energy = (rootGlow * 0.80 + machDiamond * 0.72 + 0.16) * tailFade * rimSharp * thrustGain;

    vec3 col = mix(uEdgeColor * 1.25, uCoreColor * 1.42, coreWeight) * energy;
    // 严格线性输出硬帽 <= 1.38 (< 1.4)，彻底消灭白棉花团！
    col = min(col, vec3(1.38));

    float alpha = clamp(energy * mix(0.0, 0.84, tNorm), 0.0, 0.84);
    gl_FragColor = vec4(col, alpha);
  }
`;

/** 构建极细流线气焰锥几何体：默认根部半径 0.048m，长度 0.72m，根部锁死于 y = 0 */
export function createThrusterFlameGeometry(radiusTop = 0.048, length = 0.72): THREE.BufferGeometry {
  const geo = new THREE.CylinderGeometry(radiusTop, 0.003, length, 10, 8, true);
  geo.translate(0, -length * 0.5, 0);
  const pos = geo.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const y = pos.getY(i);
    const t = Math.min(1, Math.max(0, -y / length));
    // 极致收束的针锥流线外形
    const profile = (1.0 - t * 0.22) * (1.0 + Math.sin(t * Math.PI) * 0.06);
    pos.setX(i, pos.getX(i) * profile);
    pos.setZ(i, pos.getZ(i) * profile);
  }
  geo.computeVertexNormals();
  return geo;
}

export function createThrusterFlameMaterial(
  coreHex: number,
  edgeHex: number,
): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    vertexShader,
    fragmentShader,
    uniforms: {
      uTime: { value: 0 },
      uThrust: { value: 0.0 },
      uCoreColor: { value: new THREE.Color(coreHex) },
      uEdgeColor: { value: new THREE.Color(edgeHex) },
    },
    side: THREE.FrontSide,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
}
