/**
 * v5.0《IRON CLASH // 赛博楼顶机甲对拳》—— 数据驱动模块化 PBR 材质工厂
 *
 * 彻底消灭 `isRonin` 与 `'valkyrie' | 'ronin'` 硬编码分支，全部参数直驱自 `MechaDef.palette` +
 * `MechaDef.assembly.armorFinish`（来自 `src/config/mechas.ts` 统一注册表，支持任意第 5+ 台新机体零改代码）。
 *
 * 铁律：
 * 1. `primary` / `frame` / `accent` / `silver` / `visorGlass` 五大实体装甲材质：
 *    - 编译期由 `SolidArmorMaterialSpec` 禁止任何 `emissive` / `emissiveIntensity` 字段；
 *    - 运行期在构造与每帧 `updateVisualState` 中强制锁定 `emissive = 0x000000`、`emissiveIntensity = 0.0`！
 * 2. 所有可选材质参数（`map` / `bumpMap` / `bumpScale` / `clearcoat` / `clearcoatRoughness`）
 *    严格使用条件展开，确保零 `THREE.Material: parameter '...' has value of undefined` 控制台警告！
 * 3. 仅 `fistGlowMat`（仅挂在双拳护指、小臂导管或臂刃极细能量缘上）随 `fistChargeGlow (0..1)` 点亮。
 */

import * as THREE from 'three';
import type {
  MechaDef,
  MechaId,
  MechaPaletteSpec,
  SolidArmorMaterialSpec,
} from '../../types/registry';
import { getMechaDef, MECHA_REGISTRY } from '../../config/mechas';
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

/** 将纯数据 `MechaPaletteSpec` 投影为向后兼容的 `MechaPaletteColors` 摘要表 */
export function toMechaPaletteColors(spec: MechaPaletteSpec): MechaPaletteColors {
  return {
    primaryHex: spec.primary.hex,
    frameHex: spec.frame.hex,
    accentHex: spec.accent.hex,
    silverHex: spec.silver.hex,
    visorGlassHex: spec.visor.hex,
    coreGlowHex: spec.coreGlow.hex,
    secondaryGlowHex: spec.secondaryGlow.hex,
    fistGlowHex: spec.fistGlow.activeHex,
    fistGlowPeakHex: spec.fistGlow.peakHex,
    bladeGlowHex: spec.bladeGlowHex,
    shieldHex: spec.shieldHex,
    flameCoreHex: spec.flameCoreHex,
    flameEdgeHex: spec.flameEdgeHex,
  };
}

/** 动态由 `MECHA_REGISTRY` 构建的向后兼容色板只读索引（零硬编码机甲 ID） */
export const MECHA_PALETTES: Readonly<Record<MechaId, MechaPaletteColors>> = Object.freeze(
  Object.fromEntries(
    Object.entries(MECHA_REGISTRY).map(([id, def]) => [id, toMechaPaletteColors(def.palette)]),
  ),
);

/** 向后兼容查表入口：按 `MechaId` 从 `getMechaDef(id)` 解析完整色板 */
export function createMechaPalette(id: MechaId): MechaPaletteColors {
  return toMechaPaletteColors(getMechaDef(id).palette);
}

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
  /** 仅挂在双拳护指、小臂导管或臂刃能量缘上：随 fistChargeGlow (0..1) 燃亮 */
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

/**
 * 实体装甲物理材质构造器（MeshPhysicalMaterial）：
 * - 类型级接收 `SolidArmorMaterialSpec`，编译期杜绝传入任何 `emissive` 字段；
 * - 所有可选属性严格条件展开，杜绝 `THREE.Material: parameter '...' has value of undefined`。
 */
function buildSolidPhysicalArmor(
  spec: SolidArmorMaterialSpec,
  textures: ProceduralTexturePack,
  overrides?: {
    readonly metalness?: number;
    readonly roughness?: number;
    readonly clearcoat?: number;
    readonly clearcoatRoughness?: number;
    readonly envMapIntensity?: number;
    readonly bumpScale?: number;
    readonly useDetailMap?: boolean;
    readonly useRoughnessMap?: boolean;
  },
): THREE.MeshPhysicalMaterial {
  const useDetailMap = overrides?.useDetailMap ?? spec.useDetailMap ?? false;
  const bumpScale = overrides?.bumpScale ?? spec.bumpScale;
  const clearcoat = overrides?.clearcoat ?? spec.clearcoat;
  const clearcoatRoughness = overrides?.clearcoatRoughness ?? spec.clearcoatRoughness;
  const useRoughnessMap = overrides?.useRoughnessMap ?? true;

  return new THREE.MeshPhysicalMaterial({
    color: spec.hex,
    ...(useDetailMap ? { map: textures.armorDetailMap } : {}),
    metalness: overrides?.metalness ?? spec.metalness,
    roughness: overrides?.roughness ?? spec.roughness,
    ...(clearcoat !== undefined ? { clearcoat } : {}),
    ...(clearcoatRoughness !== undefined ? { clearcoatRoughness } : {}),
    envMapIntensity: overrides?.envMapIntensity ?? spec.envMapIntensity,
    ...(bumpScale !== undefined ? { bumpMap: textures.armorBumpMap, bumpScale } : {}),
    ...(useRoughnessMap ? { roughnessMap: textures.metalRoughnessMap } : {}),
    emissive: ZERO_COLOR.clone(),
    emissiveIntensity: 0.0,
  });
}

/**
 * 实体内构/金属枢轴构造器（MeshStandardMaterial）：
 * - 同样强制零自发光 + 零 `undefined` 参数。
 */
function buildSolidStandardArmor(
  spec: SolidArmorMaterialSpec,
  textures: ProceduralTexturePack,
  overrides?: {
    readonly metalness?: number;
    readonly roughness?: number;
    readonly envMapIntensity?: number;
    readonly bumpScale?: number;
  },
): THREE.MeshStandardMaterial {
  const bumpScale = overrides?.bumpScale ?? spec.bumpScale;

  return new THREE.MeshStandardMaterial({
    color: spec.hex,
    metalness: overrides?.metalness ?? spec.metalness,
    roughness: overrides?.roughness ?? spec.roughness,
    envMapIntensity: overrides?.envMapIntensity ?? spec.envMapIntensity,
    ...(bumpScale !== undefined ? { bumpMap: textures.armorBumpMap, bumpScale } : {}),
    roughnessMap: textures.metalRoughnessMap,
    emissive: ZERO_COLOR.clone(),
    emissiveIntensity: 0.0,
  });
}

/**
 * 纯数据驱动实例化机甲材质集：
 * - 支持传入 `MechaId`（自动通过 `getMechaDef` 查表）或直接传入任意 `MechaDef`（零改代码支持第 5+ 台测试机）。
 */
export function createMechaMaterialSet(
  idOrDef: MechaId | MechaDef,
  textures: ProceduralTexturePack,
): MechaMaterialSet {
  const def: MechaDef = typeof idOrDef === 'string' ? getMechaDef(idOrDef) : idOrDef;
  const p = def.palette;
  const finish = def.assembly.armorFinish;
  const c = toMechaPaletteColors(p);

  // 1. 主装甲（恒定零自发光；深色装甲适度提升环境反射强度以便雨夜清晰读取板甲切面）
  const pr = ((p.primary.hex >> 16) & 0xff) / 255;
  const pg = ((p.primary.hex >> 8) & 0xff) / 255;
  const pb = (p.primary.hex & 0xff) / 255;
  const primaryLuma = 0.2126 * pr + 0.7152 * pg + 0.0722 * pb;
  // Continuous weighting leaves bright enamel unchanged.
  const darkMetal = 1 - THREE.MathUtils.smoothstep(primaryLuma, 0.10, 0.30);
  const primaryEnvMult = 1 + 0.64 * darkMetal;
  const primary = buildSolidPhysicalArmor(p.primary, textures, {
    metalness: finish.metalness,
    roughness: finish.roughness,
    clearcoat: finish.clearcoat,
    clearcoatRoughness: finish.clearcoatRoughness,
    envMapIntensity: finish.envMapIntensity * primaryEnvMult,
    bumpScale: finish.bumpScale,
    useDetailMap: finish.useDetailMap,
    useRoughnessMap: true,
  });

  // Preserve the red chassis hue while lifting near-black armor above the floor.
  primary.color.multiplyScalar(1 + 0.68 * darkMetal);
  primary.color.add(new THREE.Color(0x344361).multiplyScalar(0.52 * darkMetal));

  // 2. 机械肌纤维内构骨架（恒定零自发光）
  const frame = buildSolidStandardArmor(p.frame, textures, {
    metalness: finish.frameMetalness,
  });

  // 3. 装饰金属甲（恒定零自发光）
  const accent = buildSolidPhysicalArmor(p.accent, textures, {
    metalness: finish.accentFinish.metalness,
    roughness: finish.accentFinish.roughness,
    clearcoat: finish.accentFinish.clearcoat,
    clearcoatRoughness: finish.accentFinish.clearcoatRoughness,
    envMapIntensity: finish.accentFinish.envMapIntensity,
    useRoughnessMap: true,
  });

  // 4. 关节枢轴拉丝金属（恒定零自发光）
  const silver = buildSolidStandardArmor(p.silver, textures);

  // 5. 曲面航空玻璃面罩（恒定零自发光；无 roughnessMap 保持通透镜面清漆反射）
  const visorGlass = buildSolidPhysicalArmor(p.visor, textures, {
    useRoughnessMap: false,
  });

  // 6. 极细目镜缝与关节微光缝（克制高饱和，绝不泛白过曝）
  const coreBaseColor = new THREE.Color(p.coreGlow.hex);
  const coreBaseIntensity = p.coreGlow.baseIntensity;
  const coreEmissive = new THREE.MeshStandardMaterial({
    color: p.coreGlow.hex,
    metalness: 0.12,
    roughness: 0.18,
    emissive: coreBaseColor.clone(),
    emissiveIntensity: coreBaseIntensity,
  });

  const secBaseColor = new THREE.Color(p.secondaryGlow.hex);
  const secBaseIntensity = p.secondaryGlow.baseIntensity;
  const secondaryEmissive = new THREE.MeshStandardMaterial({
    color: p.secondaryGlow.hex,
    metalness: 0.12,
    roughness: 0.20,
    emissive: secBaseColor.clone(),
    emissiveIntensity: secBaseIntensity,
  });

  // 7. 专属拳锋与小臂导管蓄能材质：平时为冷峻暗金属（零发光），仅随 fistChargeGlow (0..1) 燃亮！
  const fistRestColor = new THREE.Color(finish.fistRestHex ?? p.fistGlow.restHex);
  const fistGlowColor = new THREE.Color(p.fistGlow.activeHex);
  const fistPeakColor = new THREE.Color(p.fistGlow.peakHex);
  const fistMaxIntensity = p.fistGlow.maxIntensity;
  const fistGlowMat = new THREE.MeshStandardMaterial({
    color: fistRestColor.clone(),
    metalness: 0.78,
    roughness: 0.26,
    envMapIntensity: 1.15,
    emissive: ZERO_COLOR.clone(),
    emissiveIntensity: 0.0,
  });

  // 8. 兼容接口字段（纯拳脚版本不使用长刀，保留完整材质槽接口）
  const bladeCore = new THREE.MeshStandardMaterial({
    color: p.fistGlow.peakHex,
    metalness: 0.1,
    roughness: 0.16,
    emissive: fistGlowColor.clone(),
    emissiveIntensity: 1.6,
  });

  const bladeEdge = new THREE.MeshStandardMaterial({
    color: p.bladeGlowHex,
    metalness: 0.12,
    roughness: 0.18,
    emissive: new THREE.Color(p.bladeGlowHex),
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
  const coreIdleFloor = Math.max(0.4, coreBaseIntensity - 0.07);
  const secIdleFloor = Math.max(0.35, secBaseIntensity - 0.03);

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

    // 运行期铁律：五大实体装甲/肌纤维/玻璃材质恒定 emissiveIntensity === 0.0！绝不全身发光！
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
      coreIdleFloor + (phaseTwo ? 0.18 * pulse : 0) + (overdrive ? 0.14 : 0) + clampedFlash * 0.20,
    );

    secondaryEmissive.emissive.copy(secBaseColor);
    secondaryEmissive.emissiveIntensity = Math.min(
      1.85,
      secIdleFloor + (phaseTwo ? 0.14 * pulse : 0.06 * pulse) + chargeRatio * 0.15,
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
      fistGlowMat.emissiveIntensity = Math.min(
        fistMaxIntensity,
        Math.pow(glow, 0.82) * 2.65 * crackle,
      );
    }
  };

  return {
    id: def.id,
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
