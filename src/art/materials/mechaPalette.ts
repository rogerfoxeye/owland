/**
 * v4.0《IRON CLASH // 赛博楼顶机甲对拳》双仿生格斗机甲 PBR 材质工厂
 * - `ronin`    → OBSIDIAN PHANTOM（黑金暗影格斗机）：哑光碳黑仿生装甲 + 炭灰机械肌束 + 拉丝暗金边饰 + 琥珀金目镜与炽金拳锋
 * - `valkyrie` → PEARL STRIKER（珍珠白/紫纹女武神）：高光珍珠白流线装甲 + 深炭黑机械肌纤维 + 黑色曲面玻璃面罩 + 电浆紫罗兰关节缝与电紫拳锋
 *
 * 铁律：
 * 1. primary / frame / accent / silver / visorGlass 五大实体材质在任何状态下 emissiveIntensity 恒为 0.0！
 *    绝不出现全身泛白、全身染黄或塑料发光。
 * 2. 仅新增的 `fistGlowMat`（仅挂在双拳指节护甲与小臂能量导管上）随 `fistChargeGlow (0..1)` 点亮耀眼拳锋能量！
 * 3. `coreEmissive` / `secondaryEmissive` 仅用于极细目镜光缝与微弱躯干刻缝，稳控不泛白。
 */

import * as THREE from 'three';
import type { MechaId } from '../../types/game';
import type { ProceduralTexturePack } from './proceduralTextures';

export interface MechaPaletteColors {
  readonly primaryHex: number;
  readonly frameHex: number;
  readonly accentHex: number;
  readonly silverHex: number;
  readonly visorGlassHex: number;
  readonly coreGlowHex: number;
  readonly secondaryGlowHex: number;
  readonly fistGlowHex: number;
  readonly fistGlowPeakHex: number;
  readonly bladeGlowHex: number;
  readonly shieldHex: number;
  readonly flameCoreHex: number;
  readonly flameEdgeHex: number;
}

export const MECHA_PALETTES: Record<MechaId, MechaPaletteColors> = {
  valkyrie: {
    primaryHex: 0xdde3ec,       // 珍珠白 / 浅冷钛白流线仿生装甲
    frameHex: 0x1c2029,         // 深炭黑机械肌纤维关节
    accentHex: 0xb0bac9,        // 绸缎钛银次级轮廓饰片
    silverHex: 0xc8d2e0,        // 拉丝冷铬细关节件
    visorGlassHex: 0x07090f,    // 深黑曲面航空玻璃面罩
    coreGlowHex: 0xb44cff,      // 极细电浆紫罗兰关节光缝
    secondaryGlowHex: 0x7fd8ff, // 冰蓝/淡紫极细目镜眼纹
    fistGlowHex: 0xb44cff,      // 拳锋蓄能电浆紫罗兰
    fistGlowPeakHex: 0xe3b3ff,  // 拳锋满蓄电紫高能核心
    bladeGlowHex: 0xb44cff,     // 兼容字段（拳风轨迹色）
    shieldHex: 0xb44cff,        // 小臂硬派格挡微弧闪光色
    flameCoreHex: 0xc87aff,     // 极细微喷口：电紫核心气焰
    flameEdgeHex: 0x6f28e8,     // 极细微喷口：深紫边缘
  },
  ronin: {
    primaryHex: 0x171b22,       // 哑光碳黑仿生装甲
    frameHex: 0x242934,         // 炭灰机械肌理内构
    accentHex: 0xd4a24c,        // 极细拉丝暗金边饰
    silverHex: 0x6b7482,        // 暗枪钛金属关节枢轴
    visorGlassHex: 0x0b0e14,    // 暗熏黑面甲内槽
    coreGlowHex: 0xffaa22,      // 锐利琥珀金目镜缝
    secondaryGlowHex: 0xe08218, // 暖暗琥珀金微弱能量缝
    fistGlowHex: 0xff981a,      // 拳锋蓄能炽金烈焰
    fistGlowPeakHex: 0xffe078,  // 拳锋满蓄炽金高能核心
    bladeGlowHex: 0xffaa22,     // 兼容字段（拳风轨迹色）
    shieldHex: 0xffaa22,        // 小臂硬派格挡微弧闪光色
    flameCoreHex: 0xffc040,     // 极细微喷口：炽金核心气焰
    flameEdgeHex: 0xd45212,     // 极细微喷口：灼橙边缘
  },
};

export interface MechaMaterialSet {
  readonly id: MechaId;
  readonly colors: MechaPaletteColors;
  readonly primary: THREE.MeshPhysicalMaterial;
  readonly frame: THREE.MeshStandardMaterial;
  readonly accent: THREE.MeshPhysicalMaterial;
  readonly silver: THREE.MeshStandardMaterial;
  readonly visorGlass: THREE.MeshPhysicalMaterial;
  readonly coreEmissive: THREE.MeshStandardMaterial;
  readonly secondaryEmissive: THREE.MeshStandardMaterial;
  /** 仅挂在双拳护指与小臂能量导管上：随 fistChargeGlow (0..1) 点亮紫罗兰电浆 / 炽金火焰 */
  readonly fistGlowMat: THREE.MeshStandardMaterial;
  readonly bladeCore: THREE.MeshStandardMaterial;
  readonly bladeEdge: THREE.MeshStandardMaterial;
  readonly armorMaterials: readonly (THREE.MeshStandardMaterial | THREE.MeshPhysicalMaterial)[];
  readonly allMaterials: readonly THREE.Material[];
  updateVisualState(params: {
    hitFlash: number;
    overdrive: boolean;
    phaseTwo: boolean;
    overclocked: boolean;
    chargeRatio: number;
    fistChargeGlow?: number;
    phaseShiftAlpha: number;
    isKo: boolean;
    time: number;
  }): void;
  dispose(): void;
}

const ZERO_COLOR = new THREE.Color(0x000000);
const OVERCLOCK_AMBER = new THREE.Color(0xffb830);

export function createMechaMaterialSet(
  id: MechaId,
  textures: ProceduralTexturePack,
): MechaMaterialSet {
  const c = MECHA_PALETTES[id];
  const isRonin = id === 'ronin';

  // 1. 主装甲：黑金暗影机为高级哑光碳黑，珍珠白女武神为丝滑珍珠冷钛白；恒定零自发光
  const primary = new THREE.MeshPhysicalMaterial({
    color: c.primaryHex,
    ...(isRonin ? { map: textures.armorDetailMap } : {}),
    metalness: isRonin ? 0.74 : 0.40,
    roughness: isRonin ? 0.34 : 0.28,
    clearcoat: isRonin ? 0.18 : 0.26,
    clearcoatRoughness: isRonin ? 0.24 : 0.14,
    envMapIntensity: isRonin ? 1.32 : 1.15,
    bumpMap: textures.armorBumpMap,
    bumpScale: isRonin ? 0.022 : 0.013,
    roughnessMap: textures.metalRoughnessMap,
    emissive: ZERO_COLOR.clone(),
    emissiveIntensity: 0.0,
  });

  // 2. 机械肌纤维内构骨架：哑光炭灰 / 深炭黑肌束，拉出强烈明暗反差与生物机械肌肉感；恒定零自发光
  const frame = new THREE.MeshStandardMaterial({
    color: c.frameHex,
    metalness: isRonin ? 0.64 : 0.58,
    roughness: 0.56,
    envMapIntensity: 0.88,
    bumpMap: textures.armorBumpMap,
    bumpScale: 0.026,
    roughnessMap: textures.metalRoughnessMap,
    emissive: ZERO_COLOR.clone(),
    emissiveIntensity: 0.0,
  });

  // 3. 装饰金属甲：Ronin 极细拉丝暗金边饰 / Valkyrie 绸缎冷钛轮廓件；恒定零自发光
  const accent = new THREE.MeshPhysicalMaterial({
    color: c.accentHex,
    metalness: isRonin ? 0.92 : 0.76,
    roughness: isRonin ? 0.22 : 0.25,
    clearcoat: isRonin ? 0.20 : 0.22,
    clearcoatRoughness: 0.16,
    envMapIntensity: isRonin ? 1.52 : 1.26,
    bumpMap: textures.armorBumpMap,
    bumpScale: 0.010,
    roughnessMap: textures.metalRoughnessMap,
    emissive: ZERO_COLOR.clone(),
    emissiveIntensity: 0.0,
  });

  // 4. 关节枢轴拉丝金属；恒定零自发光
  const silver = new THREE.MeshStandardMaterial({
    color: c.silverHex,
    metalness: 0.91,
    roughness: 0.21,
    envMapIntensity: 1.32,
    roughnessMap: textures.metalRoughnessMap,
    emissive: ZERO_COLOR.clone(),
    emissiveIntensity: 0.0,
  });

  // 5. 曲面深黑航空玻璃面罩（女武神标志性黑面罩 / 暗影机熏黑面槽）；恒定零自发光
  const visorGlass = new THREE.MeshPhysicalMaterial({
    color: c.visorGlassHex,
    metalness: 0.20,
    roughness: 0.06,
    clearcoat: 1.0,
    clearcoatRoughness: 0.03,
    envMapIntensity: 1.85,
    emissive: ZERO_COLOR.clone(),
    emissiveIntensity: 0.0,
  });

  // 6. 极细目镜缝与关节微光缝（克制高饱和，绝不泛白过曝）
  const coreBaseColor = new THREE.Color(c.coreGlowHex);
  const coreEmissive = new THREE.MeshStandardMaterial({
    color: c.coreGlowHex,
    metalness: 0.12,
    roughness: 0.18,
    emissive: coreBaseColor.clone(),
    emissiveIntensity: 1.55,
  });

  const secBaseColor = new THREE.Color(c.secondaryGlowHex);
  const secondaryEmissive = new THREE.MeshStandardMaterial({
    color: c.secondaryGlowHex,
    metalness: 0.12,
    roughness: 0.20,
    emissive: secBaseColor.clone(),
    emissiveIntensity: 1.35,
  });

  // 7. 专属拳锋与小臂导管蓄能材质：平时为冷峻暗金属（零发光），随 fistChargeGlow (0..1) 燃起紫电 / 炽金烈焰！
  const fistRestColor = new THREE.Color(isRonin ? 0x3a2d1b : 0x2a2138);
  const fistGlowColor = new THREE.Color(c.fistGlowHex);
  const fistPeakColor = new THREE.Color(c.fistGlowPeakHex);
  const fistGlowMat = new THREE.MeshStandardMaterial({
    color: fistRestColor.clone(),
    metalness: 0.78,
    roughness: 0.26,
    envMapIntensity: 1.15,
    emissive: ZERO_COLOR.clone(),
    emissiveIntensity: 0.0,
  });

  // 8. 兼容旧接口字段（纯拳脚版本不使用长刀，但保留接口完整性）
  const bladeCore = new THREE.MeshStandardMaterial({
    color: c.fistGlowPeakHex,
    metalness: 0.1,
    roughness: 0.16,
    emissive: fistGlowColor.clone(),
    emissiveIntensity: 1.6,
  });

  const bladeEdge = new THREE.MeshStandardMaterial({
    color: c.bladeGlowHex,
    metalness: 0.12,
    roughness: 0.18,
    emissive: new THREE.Color(c.bladeGlowHex),
    emissiveIntensity: 1.4,
    transparent: true,
    opacity: 0.85,
  });

  const armorMaterials = [primary, frame, accent, silver, visorGlass] as const;
  const allMaterials: THREE.Material[] = [
    primary,
    frame,
    accent,
    silver,
    visorGlass,
    coreEmissive,
    secondaryEmissive,
    fistGlowMat,
    bladeCore,
    bladeEdge,
  ];

  let wasPhaseTransparent = false;
  const tmpColor = new THREE.Color();

  const updateVisualState: MechaMaterialSet['updateVisualState'] = ({
    hitFlash,
    overdrive,
    phaseTwo,
    overclocked,
    chargeRatio,
    fistChargeGlow = 0,
    phaseShiftAlpha,
    isKo,
    time,
  }) => {
    const clampedFlash = Math.max(0, Math.min(1, hitFlash));
    const clampedAlpha = Math.max(0.16, Math.min(1, phaseShiftAlpha));
    const needTransparent = clampedAlpha < 0.985;

    if (needTransparent !== wasPhaseTransparent) {
      wasPhaseTransparent = needTransparent;
      for (let i = 0; i < armorMaterials.length; i++) {
        armorMaterials[i].transparent = needTransparent;
        armorMaterials[i].needsUpdate = true;
      }
      fistGlowMat.transparent = needTransparent;
      fistGlowMat.needsUpdate = true;
    }

    // 铁律：五大实体装甲/肌纤维/玻璃材质恒定 emissiveIntensity === 0.0！绝不全身发光！
    for (let i = 0; i < armorMaterials.length; i++) {
      const m = armorMaterials[i];
      m.opacity = clampedAlpha;
      m.emissive.copy(ZERO_COLOR);
      m.emissiveIntensity = 0.0;
    }
    fistGlowMat.opacity = clampedAlpha;

    if (isKo) {
      const flicker = Math.max(0, Math.sin(time * 22.0) * 0.5 + 0.12) * 0.30;
      coreEmissive.emissiveIntensity = flicker;
      secondaryEmissive.emissiveIntensity = flicker * 0.5;
      fistGlowMat.color.copy(fistRestColor);
      fistGlowMat.emissive.copy(ZERO_COLOR);
      fistGlowMat.emissiveIntensity = 0.0;
      return;
    }

    // 极细目镜缝与躯干关节微光（极度克制，只保轮廓科技神韵）
    const pulseFreq = phaseTwo ? 11.0 : overclocked ? 14.0 : 4.8;
    const pulse = 0.5 + 0.5 * Math.sin(time * pulseFreq);

    coreEmissive.emissive.copy(coreBaseColor);
    if (overclocked) {
      coreEmissive.emissive.lerp(OVERCLOCK_AMBER, 0.30 + 0.15 * pulse);
    }
    coreEmissive.emissiveIntensity = Math.min(
      2.05,
      1.48 + (phaseTwo ? 0.18 * pulse : 0) + (overdrive ? 0.14 : 0) + clampedFlash * 0.20,
    );

    secondaryEmissive.emissive.copy(secBaseColor);
    secondaryEmissive.emissiveIntensity = Math.min(
      1.85,
      1.32 + (phaseTwo ? 0.14 * pulse : 0.06 * pulse) + chargeRatio * 0.15,
    );

    // 专属拳锋能量（仅双拳护指 + 小臂能量导管）：严格由 fistChargeGlow (0..1) 驱动！
    const glow = Math.max(0, Math.min(1, fistChargeGlow));
    if (glow <= 0.015) {
      fistGlowMat.color.copy(fistRestColor);
      fistGlowMat.emissive.copy(ZERO_COLOR);
      fistGlowMat.emissiveIntensity = 0.0;
    } else {
      const crackle = 0.90 + 0.18 * Math.sin(time * 42.0) * glow;
      tmpColor.copy(fistGlowColor).lerp(fistPeakColor, glow * glow * 0.65);
      fistGlowMat.color.copy(fistRestColor).lerp(tmpColor, Math.min(1, glow * 1.25));
      fistGlowMat.emissive.copy(tmpColor);
      // 充能拳锋耀眼醒目，且不污染躯干与四肢主装甲
      fistGlowMat.emissiveIntensity = Math.min(2.85, Math.pow(glow, 0.82) * 2.65 * crackle);
    }
  };

  return {
    id,
    colors: c,
    primary,
    frame,
    accent,
    silver,
    visorGlass,
    coreEmissive,
    secondaryEmissive,
    fistGlowMat,
    bladeCore,
    bladeEdge,
    armorMaterials,
    allMaterials,
    updateVisualState,
    dispose() {
      for (const m of allMaterials) {
        m.dispose();
      }
    },
  };
}
