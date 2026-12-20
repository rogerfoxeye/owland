# v5.0 美术架构专项规范：模块化程序化机甲部件拼装体系（零外部资源）

> **文档状态**：v5.0 架构设计规范（只读审计基线：`src/art/mechaFactory.ts` L1-L4333、`src/art/materials/mechaPalette.ts` L1-L342）
> **核心目标**：彻底消灭 `mechaFactory.ts` 与 `mechaPalette.ts` 中的 `isRonin` / `'valkyrie' | 'ronin'` 硬编码分支，重构为**零外部资源、纯数据驱动的模块化程序化部件插槽 + PBR 色板配置 + 动作原语（Pose Primitives）**架构，在保证 `valkyrie` 与 `ronin` **100% 像素/几何/挂点级回归保真**的前提下，零代码扩展出 `titan`（赤铸泰坦）、`phantom`（苍刃幻影）及未来任意新机体。

---

## 1. 现状只读审计与 100% 回归保真契约（Zero-Regression Contract）

### 1.1 硬编码分支全量清点（必须 100% 消除）

#### (A) `src/art/materials/mechaPalette.ts` 审计清单（11 处）

| 行号 | 当前硬编码写法 | 归属职责 | v5.0 Schema 替代字段 |
|---|---|---|---|
| L33 | `MECHA_PALETTES: Record<MechaId, MechaPaletteColors>` | 仅限双机固定色板 | `MECHA_ASSEMBLY_PRESETS[id].palette`（开放扩展 `MechaPaletteSpec`） |
| L104 | `const isRonin = id === 'ronin';` | 材质参数分支开关 | 彻底删除，全部由 `MechaPaletteSpec` 直驱 |
| L109 | `...(isRonin ? { map: textures.armorDetailMap } : {})` | 主装甲细节贴图开关 | `palette.primary.useDetailMap: boolean` |
| L110-L116 | `primary` 的 `metalness / roughness / clearcoat / clearcoatRoughness / envMapIntensity / bumpScale` 三元分支 | 主装甲物理质地 | `palette.primary.{metalness, roughness, clearcoat, clearcoatRoughness, envMapIntensity, bumpScale}` |
| L125 | `frame.metalness: isRonin ? 0.64 : 0.58` | 肌纤维内构金属度 | `palette.frame.metalness` |
| L138-L142 | `accent` 的 `metalness / roughness / clearcoat / envMapIntensity` 三元分支 | 边饰金属质地 | `palette.accent.{metalness, roughness, clearcoat, envMapIntensity}` |
| L193 | `fistRestColor = isRonin ? 0x3a2d1b : 0x2a2138` | 拳锋静息金属底色 | `palette.fistGlow.restHex` |

#### (B) `src/art/mechaFactory.ts` 审计清单（18 处）

| 行号 | 部位/阶段 | 当前硬编码写法 | v5.0 模块化归属 |
|---|---|---|---|
| L742 | 骨架构建入口 | `const isRonin = this.id === 'ronin';` | 彻底删除，改接收 `MechaAssemblySpec` |
| L860 | Pelvis 侧胯护片 | `isRonin ? 'primary' : 'accent'` | `trimRouting.pelvisSideSlot` |
| L877 | Pelvis 腰侧饰条 | `isRonin ? 'accent' : 'coreEmissive'` | `trimRouting.trimLineSlot` |
| L886 | Pelvis 腰带中扣 | `isRonin ? 'accent' : 'primary'` | `trimRouting.beltBuckleSlot` |
| L940 | Torso 锁骨弧脊 | `isRonin ? 'accent' : 'primary'` | `chestStyle`（`angular_core` vs `streamlined`） |
| L955 | Torso 胸下缘饰线 | `isRonin ? 'accent' : 'coreEmissive'` | `trimRouting.trimLineSlot` |
| L1011 | Torso 中央胸骨槽 | `isRonin ? 'coreEmissive' : 'coreEmissive'` | 冗余分支，固定 `coreEmissive`（按 `chestStyle` 决定形态） |
| L1042 | Torso 脊椎骨节 | `isRonin ? 'accent' : 'silver'` | `spineStyle`（`gold_crest` vs `titanium_violet`） |
| L1047-L1053 | Torso 背脊竖直光条 | `if (!isRonin)` 添加 `coreEmissive` 细条 | `spineStyle === 'titanium_violet'` 内置部件 |
| L1094-L1283 | Head 完整头雕 | `if (isRonin) { ... } else { ... }` | `headStyle` 独立构建器注册表（4 选 1） |
| L1305 | Shoulder 球窝环 | `isRonin ? 'accent' : 'coreEmissive'` | `trimRouting.trimLineSlot` |
| L1331 | Shoulder 下缘细饰 | `isRonin ? 'accent' : 'coreEmissive'` | `shoulderStyle` + `trimRouting.trimLineSlot` |
| L1414 | Forearm 外侧臂脊 | `isRonin ? 'accent' : 'accent'` | 冗余分支，按 `forearmStyle` 构建 |
| L1523 | Fist 腕环 | `isRonin ? 'accent' : 'silver'` | `trimRouting.jointRingSlot` |
| L1600 | Thigh 外侧饰线 | `isRonin ? 'accent' : 'coreEmissive'` | `trimRouting.trimLineSlot` |
| L1656 | Knee 护膝中饰 | `isRonin ? 'accent' : 'coreEmissive'` | `trimRouting.trimLineSlot` |
| L1726 | Ankle 护踝圆片 | `isRonin ? 'accent' : 'silver'` | `trimRouting.jointRingSlot` |
| L1804 | 动画呼吸相位 | `this.id === 'valkyrie' ? 0 : 1.85` | `animProfile.idlePhaseOffset` |
| L2007-L2031 | `dash_attack` 姿态 | `if (this.id === 'valkyrie')` 飞膝 vs 贴地贯拳 | `actionPoseMap.dash_attack`（`'flying_knee'` vs `'low_lunge'`） |

---

### 1.2 100% 回归保真硬性标准（铁律）

重构完成后，`valkyrie` 与 `ronin` 通过新预设拼装产出的 `MechaRig` **必须满足以下 6 条可机测铁律**：

1. **几何与比例 100% 一致**：`bodyScale` 均为 `{ width: 1.0, height: 1.0, depth: 1.0 }`；15 根骨骼的 `position`、各部件 `LoftRing` 顶点坐标、法线朝向（严格外法线）、三角面数与局部包围盒误差严格为 **`0.0000m`**。
2. **五大实体材质恒定零自发光铁律**：任何机体（含 `valkyrie` / `ronin` / `titan` / `phantom` 及未来新机）在任何战斗状态（待机、受击、过载、超频、Phase II、蓄力、大招、KO）下，`armorMaterials = [primary, frame, accent, silver, visorGlass]` 恒满足：
   - `m.emissive.equals(0x000000)`
   - `m.emissiveIntensity === 0.0`
   - 仅 `fistGlowMat`（仅挂在双拳指节/小臂导管或武备能量刃口）随 `fistChargeGlow (0..1)` 点亮（上限 `<= 2.85`）；`coreEmissive` / `secondaryEmissive` 仅用于极细目镜缝与微弱刻线（上限 `<= 2.05 / 1.85`）。
3. **零 `undefined` 材质参数警告**：沿用 `...(cfg.useDetailMap ? { map: textures.armorDetailMap } : {})` 条件展开写法，确保 Three.js 控制台零 `THREE.Material: parameter '...' has value of undefined` 告警。
4. **骨骼挂点（Sockets）100% 对齐与新增 `visor`**：
   - 保持全部既有 `MechaSocketName` 挂点及局部坐标在 `bodyScale = (1,1,1)` 时完全不变：
     - `rightHand`：`rightFist` 子节点 `(0, -0.18, 0.10)`
     - `leftHand`：`leftFist` 子节点 `(0, -0.18, 0.10)`
     - `bladeTip`：`rightFist` 子节点 `(0, -0.20, 0.11)`
     - `bladeBase`：`rightForearm` 子节点 `(0, -0.48, 0.04)`
     - `muzzle`：`leftFist` 子节点 `(0, -0.18, 0.11)`
     - `chest`：`torso` 子节点 `(0, 0.72, 0.34)`
   - 新增可选挂点 `visor`（`head` 子节点，由 `headStyle` 精确标定眼缝中心，例如 `aero_helmet` 为 `(0, 0.295, 0.245)`、`horned_samurai` 为 `(0, 0.295, 0.220)`），供镜头眼部特写与觉醒拖尾定位。
5. **物理接地与精确弹反碰撞子系统零退化**：
   - `buildFistSupportCloud`、`buildFistExactMesh`（静态 BVH 三角面精确距离）、`buildBodyGroundParts`（15 骨骼真实承重点）与 `GROUND_TARGET_Y = 0.0001` 全部在模块化部件拼装**完成之后**基于实际网格动态采样，天然适配 `titan` 厚重桩拳/重靴与 `phantom` 纤细双刃臂，**零穿地、零浮空、零穿模**。
6. **微喷口克制铁律与无泡泡护盾铁律延续**：
   - 尾焰平时 `uThrust === 0.0` 且 `visible = false`，仅冲刺/跃击/大招瞬间喷出且线性硬帽 `<= 1.38`；
   - `shieldMesh` 仍为交叉小臂前方极小曲面冲击弧光，平时隐藏。

---

## 2. 模块化部件插槽与材质色板 Schema（`MechaAssemblySpec`）

### 2.1 TypeScript 核心类型定义（零外部资源）

建议落地于 `src/art/assembly/types.ts`（对外由 `src/art/mechaFactory.ts` 与 `src/art/materials/mechaPalette.ts` 消费）：

```ts
export type HeadStyle =
  | 'aero_helmet'      // 光滑封闭航空圆盔 + 大曲面黑玻璃面罩 + 细弧眼纹（Valkyrie）
  | 'horned_samurai'   // 流线暗影颅壳 + 尖锐后掠双角 + 倒八字锐眼 + 下颌甲（Ronin）
  | 'flat_siege'       // 平顶重装攻城盔 + 宽厚防爆额甲 + 沉嵌单横槽熔岩目镜（Titan）
  | 'sharp_ninja';     // 尖锐楔形疾风面甲 + 后掠双耳翼 + V 型锐利量子复眼（Phantom）

export type ShoulderStyle =
  | 'sleek_pauldrons'  // 圆弧流线贴合三角肌肩甲 + 细光饰（Valkyrie）
  | 'layered_blade'    // 分层锐角暗影肩甲 + 金属下缘饰脊（Ronin）
  | 'heavy_bulk'       // 双层宽厚重盾肩甲 + 外挂斜角反应装甲块 + 散热孔（Titan）
  | 'wing_fin';        // 轻量化上掠翼状空气动力学肩甲 + 切风翼片（Phantom）

export type ChestStyle =
  | 'streamlined'      // 雕塑感光滑分段胸肌甲 + 三段腹甲 + 细光胸骨槽（Valkyrie）
  | 'angular_core'     // 凌厉分面胸肌甲 + 金属锁骨弧脊 + 暗金肋线（Ronin）
  | 'fortress_plate'   // 重装堡垒前倾厚胸盾 + 铆钉防爆护领 + 沉嵌熔炉核心栅格（Titan）
  | 'slim_vector';     // 纤细高速矢量倒三角胸甲 + V 型锐切气道 + 量子能量纵缝（Phantom）

export type SpineStyle =
  | 'titanium_violet'  // 5 节钛银仿生脊椎 + 竖直能量光条 + 双肩胛微喷口（Valkyrie）
  | 'gold_crest'       // 5 节暗金雕塑脊节 + 猎豹流线背甲 + 双肩胛微喷口（Ronin）
  | 'dual_exhaust'     // 重装双联高压热排气管 + 粗壮工业脊柱散热鳍 + 强化双喷口（Titan）
  | 'thruster_fins';   // 后掠双矢量推进稳定翼 + 极简轻量化背脊 + 高速四微喷口（Phantom）

export type ForearmStyle =
  | 'gauntlet'         // 流线重装格斗护腕 + 双能量导管 + 重装指节拳（Valkyrie）
  | 'bracer_blade'     // 强化金属脊暗影护腕 + 双能量导管 + 铁拳指节（Ronin）
  | 'pile_bunker'      // 超厚重攻城打桩机护臂 + 外挂重盾防撞板 + 巨型液压撞击拳（Titan）
  | 'twin_edge';       // 纤细流线臂甲 + 外侧双联短高频切风臂刃 + 轻量化疾风拳（Phantom）

export interface BodyScale {
  /** 水平宽度倍率（肩宽/胸宽/胯宽/四肢横向粗细），1.0 = 标准 3.8m 仿生格斗体 */
  readonly width: number;
  /** 垂直高度倍率（骨骼纵向长度，影响站高与步幅），1.0 = 标准 3.82m */
  readonly height: number;
  /** 前后厚度倍率（胸背厚度/四肢前后径），1.0 = 标准 */
  readonly depth: number;
}

/** 实体装甲物理材质配置（严禁包含任何 emissive 字段，编译期锁死零自发光铁律！） */
export interface SolidArmorMaterialSpec {
  readonly hex: number;
  readonly metalness: number;
  readonly roughness: number;
  readonly envMapIntensity: number;
  readonly bumpScale?: number;
  readonly clearcoat?: number;
  readonly clearcoatRoughness?: number;
  readonly useDetailMap?: boolean;
}

/** 完整单机 PBR 材质色板 Schema */
export interface MechaPaletteSpec {
  /** 主装甲（Physical，恒定 emissiveIntensity === 0.0） */
  readonly primary: SolidArmorMaterialSpec;
  /** 机械肌纤维内构骨架（Standard，恒定 emissiveIntensity === 0.0） */
  readonly frame: SolidArmorMaterialSpec;
  /** 次级装饰金属甲（Physical，恒定 emissiveIntensity === 0.0） */
  readonly accent: SolidArmorMaterialSpec;
  /** 关节枢轴拉丝金属（Standard，恒定 emissiveIntensity === 0.0） */
  readonly silver: SolidArmorMaterialSpec;
  /** 曲面玻璃面罩（Physical，恒定 emissiveIntensity === 0.0） */
  readonly visor: SolidArmorMaterialSpec;
  /** 极细目镜主光缝 / 关节微光缝 */
  readonly coreGlow: {
    readonly hex: number;
    readonly baseIntensity: number;  // 建议 1.40 ~ 1.65，上限硬帽 2.05
  };
  /** 次级极细眼纹 / 辅助微光缝 */
  readonly secondaryGlow: {
    readonly hex: number;
    readonly baseIntensity: number;  // 建议 1.25 ~ 1.45，上限硬帽 1.85
  };
  /** 专属拳锋护指与小臂能量导管（平时静息零发光，仅随 fistChargeGlow 0..1 燃亮） */
  readonly fistGlow: {
    readonly restHex: number;        // fistChargeGlow === 0 时的冷峻暗金属底色
    readonly activeHex: number;      // 充能主色
    readonly peakHex: number;        // 满蓄高能核心色
    readonly maxIntensity?: number;  // 默认 2.85
  };
  /** 极小格挡冲击偏转弧光色 */
  readonly shieldHex: number;
  /** 拳风/兼容拖尾色 */
  readonly bladeGlowHex: number;
  /** 微喷口流线气焰（硬帽 <= 1.38） */
  readonly flameCoreHex: number;
  readonly flameEdgeHex: number;
}

/** 细节饰条材质槽路由（彻底消灭 10 处散落于胯/胸/肩/腿/踝的 isRonin 三元表达式） */
export interface TrimMaterialRouting {
  readonly pelvisSideSlot: 'primary' | 'accent';
  readonly beltBuckleSlot: 'primary' | 'accent';
  readonly trimLineSlot: 'accent' | 'coreEmissive';
  readonly jointRingSlot: 'accent' | 'silver';
}

/** 单台机甲完整程序化拼装配置 Schema */
export interface MechaAssemblySpec {
  readonly id: string;
  readonly codename: string;
  readonly displayName: string;
  readonly headStyle: HeadStyle;
  readonly shoulderStyle: ShoulderStyle;
  readonly chestStyle: ChestStyle;
  readonly spineStyle: SpineStyle;
  readonly forearmStyle: ForearmStyle;
  readonly bodyScale: BodyScale;
  readonly trimRouting: TrimMaterialRouting;
  readonly palette: MechaPaletteSpec;
  readonly animProfile: MechaAnimProfile;
}
```

---

### 2.2 `bodyScale` 骨骼与曲面缩放数学法则（防关节椭圆畸变 & 防穿地）

**严禁直接对 `root.scale.set(w, h, d)` 做非等比缩放！** 原因：非等比 `root.scale` 会导致子骨骼旋转时发生严重**剪切畸变（Shear Distortion）**——例如前臂抬平后横截面变扁、360° 旋踢时腿部在水平面拉长变形！

v5.0 采用**装配期局部坐标烘焙 + 骨骼枢纽重算（Bake-at-Build）**策略：

1. **骨骼枢纽坐标按分量缩放**（所有骨骼 `scale` 保持 `(1, 1, 1)`，零剪切！）：
   - `sx = bodyScale.width`, `sy = bodyScale.height`, `sz = bodyScale.depth`
   - `limbRad = Math.sqrt(sx * sz)`（四肢径向粗细均值，保证上臂/前臂/大腿/小腿旋转后截面始终圆润！）
   - 关键枢纽计算公式（当 `sx = sy = sz = 1` 时严格退化为 v4.x 精确常量）：
     - `pelvis.y`（默认待机基准）`= 1.82 * sy`
     - `torso.pos = (0, 0.24 * sy, 0)`
     - `head.pos = (0, 1.12 * sy, 0.03 * sz)`
     - `rightShoulder / leftShoulder.pos = (∓0.54 * sx, 0.94 * sy, 0)`
     - `rightForearm / leftForearm.pos = (0, -0.64 * sy, 0)`
     - `rightFist / leftFist.pos = (0, -0.58 * sy, 0.02 * limbRad)`
     - `leftHip / rightHip.pos = (±0.22 * sx, -0.06 * sy, 0)`
     - `leftKnee / rightKnee.pos = (0, -0.90 * sy, 0)`
     - `leftAnkle / rightAnkle.pos = (0, -0.84 * sy, 0)`
2. **网格局部顶点在 `PartCollector` 烘焙缩放**：
   - **躯干 / 骨盆 / 脊背**：`scale = [sx, sy, sz]`（宽胸厚背敦实感直出）。
   - **头部**：采用柔和均值 `headScale = Math.cbrt(sx * sy * sz) * 0.5 + 0.5`（避免泰坦头部变成大扁球或幻影头部变成细针，保持英雄头身比！）。
   - **四肢（肩/上臂/前臂/拳/大腿/小腿/靴）**：径向采用 `limbRad`、纵向采用 `sy`（`scale = [limbRad, sy, limbRad]`），**关节圆柱与球窝保持正圆**！
3. **挂点与 IK / 接地自动适配**：
   - 挂点坐标乘对应骨骼局部烘焙缩放（如 `rightHand = (0, -0.18 * sy, 0.10 * limbRad)`，`chest = (0, 0.72 * sy, 0.34 * sz)`）；
   - `poseClashArm` 与 `solveArmIk` 读取实际 `forearm.position.length()` 与 `socket` 实时距离，**无需硬编码臂长**；
   - `alignParryContact` 的 `maxArmReach` 改为动态计算：`upperLen + lowerLen - 0.04`（原 `1.24m` 为 `0.64 + 0.64 - 0.04` 的特例），保证宽肩长臂的 `titan` 与纤细的 `phantom` 弹反双拳完美贴合！
   - `GROUND_TARGET_Y = 0.0001` 接地自动从烘焙后的 `bootSupportClouds` 与 `bodyGroundParts` 测量，保证任意 `bodyScale` 下靴底实零贴台！

---

### 2.3 五大插槽 × 20 种程序化几何构建规范（零外部资源）

所有部件仅使用 `mechaFactory.ts` 内已验证外法线 100% 正确的 6 个程序化原语：`createBionicLoft`、`createThickArcShell`、`createLathePart`、`createSweptHorn`、`createSculptedSphere`、`createRoundedStrip`。

#### (1) `headStyle`（头雕插槽 — 挂于 `head` 骨骼）

| 样式 ID | 轮廓特征与零外部资源几何配方 | `visor` 挂点局部坐标 |
|---|---|---|
| `aero_helmet` | **100% 复用 v4.x Valkyrie**：22 段光滑圆润珍珠白颅壳 `createBionicLoft` + 大曲面黑玻璃面罩 `createSculptedSphere(0.156, 0.132, 0.155)` + 精致护颌 `createThickArcShell` + 细弧眼纹 `createSweptHorn` + 双圆形耳罩 `createLathePart` + 细光耳环 `TorusGeometry`。 | `(0, 0.295, 0.245)` |
| `horned_samurai` | **100% 复用 v4.x Ronin**：流线后掠碳黑颅壳 + 深黑面甲内槽 + 凌厉下颌甲 + 暗金下颌脊 + 倒八字双锐眼 `createRoundedStrip` + 压眉暗金饰线 + 标志性尖锐后掠双角（主壳 + 金锋刃边）+ 脸颊护鳃 + 头顶中脊冠线。 | `(0, 0.295, 0.220)` |
| `flat_siege` | **赤铸泰坦平顶重盔**：宽厚低矮平顶主盔 `createBionicLoft`（顶部 `y=0.43` 宽平收口 `rx: 0.165, rz: 0.20`，整体比标准略沉稳厚重）+ 眉骨外突防爆额甲 `createThickArcShell(0.16π..0.84π, thickness: 0.048)` + 深嵌宽横槽黑玻璃目镜 + 单条锐利沉嵌熔岩橙水平扫描光缝 `createRoundedStrip(0.21, 0.020, 0.022)` + 两侧厚重六角感腮部防撞护颊 + 颈侧双粗液压护领。 | `(0, 0.285, 0.235)` |
| `sharp_ninja` | **苍刃幻影锐面甲**：修长前尖后掠楔形颅壳 `createBionicLoft`（前额突出 `frontScale: 1.24`，后脑锐尖收尾 `backScale: 1.32`）+ 倾斜尖锐暗色玻璃护目镜面 + 紧贴面部的双段 V 型量子青锐眼缝 `createSweptHorn` + 两侧高后掠空气动力学薄耳翼（4 控制点极细渐尖 `createSweptHorn`，与浪人粗弯角明显区隔，呈锐直战机尾翼感）+ 紧致尖收下巴面罩。 | `(0, 0.290, 0.240)` |

#### (2) `shoulderStyle`（肩甲插槽 — 挂于 `leftShoulder` / `rightShoulder`）

| 样式 ID | 轮廓特征与零外部资源几何配方 | 视觉辨识度 |
|---|---|---|
| `sleek_pauldrons` | **100% 复用 v4.x Valkyrie**：球窝 + `trimLineSlot` 关节环 + 单层圆弧三角肌壳 `createThickArcShell` + 下缘细流线饰条 + 饱满仿生上臂。 | 丝滑航空流线圆肩 |
| `layered_blade` | **100% 复用 v4.x Ronin**：球窝 + 暗金关节环 + 圆弧三角肌壳 + 下缘暗金锋饰条 + 上臂外侧流线贴片（**严格保真模式下与 v4.x Ronin 顶点完全一致**）。 | 黑金凌厉暗影肩 |
| `heavy_bulk` | **赤铸泰坦重盾肩甲**：加宽加厚双层叠合重装肩甲——内层厚重弧形护肩（`rx` 扩至 `0.265`, `thickness: 0.058`）+ 外层上翘斜切反应装甲厚盾片 `createThickArcShell`（覆盖 `-0.42π..+0.42π`，顶部平切肩峰延伸至 `y=0.26`）+ 3 枚外露重工防撞肋条 `createRoundedStrip` + 暗沉熔岩橙细缝警示口（绝不泛滥发光）。 | 堡垒级宽肩霸气剪影 |
| `wing_fin` | **苍刃幻影翼状肩甲**：轻量化紧贴肩壳（`rx: 0.175`, `thickness: 0.032`）+ 肩外上侧斜后掠 38° 双片锐利切风翼鳍 `createSweptHorn`（上主翼尖伸展至 `[sx*0.36, 0.28, -0.22]`，下副翼贴合跟随）+ 翼根极细量子青矢量光槽。 | 战机疾风刺客轮廓 |

#### (3) `chestStyle`（胸背腹甲插槽 — 挂于 `torso`）

| 样式 ID | 轮廓特征与零外部资源几何配方 | 视觉辨识度 |
|---|---|---|
| `streamlined` | **100% 复用 v4.x Valkyrie**：仿生肌束躯干 + 双侧光滑胸肌厚壳 + `primary` 锁骨流线弧脊 + `coreEmissive` 胸下缘细缝 + 胸骨细槽 + 3 段流线腹甲 + 高领颈环。 | 白甲黑肌雕塑流线 |
| `angular_core` | **100% 复用 v4.x Ronin**：仿生肌束躯干 + 双侧胸肌厚壳 + `accent` 拉丝暗金锁骨弧脊 + `accent` 暗金胸下缘饰线 + 胸骨琥珀细槽 + 3 段腹甲 + 高领颈环。 | 黑金倒三角暗影武士 |
| `fortress_plate` | **赤铸泰坦堡垒重胸甲**：厚重前倾多段重装胸盾（`frontScale` 抬至 `1.38`，`thickness: 0.068`，左右胸甲向中线靠拢并叠加前突防撞胸梁）+ 高耸重型护喉防爆高领（包裹 `0.78π..2.22π` 达 `y=1.18`）+ 深嵌胸口双格栅熔炉散热缝（极细 2 条 `coreEmissive` 熔岩橙横缝藏于暗色深槽内）+ 2 段宽厚重装腹盾甲。 | 厚重攻城压迫感 |
| `slim_vector` | **苍刃幻影纤细矢量胸甲**：紧凑锐利 V 型倒三角分段胸甲（`thickness: 0.038`，斜角前收更贴身）+ 双斜 V 切风导流槽 `createSweptHorn` + 胸骨细长锐利量子青纵缝（`w: 0.016, h: 0.28`）+ 4 段精细窄腹肌甲片，侧腰露出大量深海蓝肌纤维束。 | 极速刺客紧身战衣感 |

#### (4) `spineStyle`（脊背与微喷口插槽 — 挂于 `torso` 背部）

| 样式 ID | 轮廓特征与零外部资源几何配方 | 微喷口挂载点（平时 `uThrust = 0` 隐藏） |
|---|---|---|
| `titanium_violet` | **100% 复用 v4.x Valkyrie**：双肩胛白甲 + 5 节 `silver` 仿生脊骨球 + 背脊竖直 `coreEmissive` 紫光细条 + 双肩胛隐蔽微喷口。 | 2 × 肩胛 `[±0.20, 0.74, -0.34]`, `rot: [0.42, 0, ±0.14]` |
| `gold_crest` | **100% 复用 v4.x Ronin**：双肩胛碳黑甲 + 5 节 `accent` 暗金脊骨球（无背脊长光条）+ 双肩胛隐蔽微喷口。 | 2 × 肩胛 `[±0.20, 0.74, -0.34]`, `rot: [0.42, 0, ±0.14]` |
| `dual_exhaust` | **赤铸泰坦双联重排气管**：加厚重装肩胛背甲 + 两侧肩后斜上伸出的**双联工业高压重排气管** `createLathePart`（粗壮暗钢外筒 + 银色隔热箍 + 斜切排气口，位于 `[±0.28, 0.96, -0.36]` 微微高出肩线）+ 中轴厚重工业脊柱散热鳍（5 片横向 `createRoundedStrip`）+ 粗短高压双推力喷口。 | 2 × 背部强化微喷口 `[±0.24, 0.66, -0.38]`, `rot: [0.48, 0, ±0.12]`, `r=0.052` |
| `thruster_fins` | **苍刃幻影后掠推进翼**：紧凑轻量化流线背甲 + 脊柱中轴极细量子青光脊 + 左右对称后掠 42° 的**一对紧凑矢量稳定推进翼**（非大号高达翅膀！长度仅 `0.62m` 紧致后掠贴背，`createSweptHorn` 刀锋薄翼面 + 内嵌极细量子青导流线）+ 四联极细矢量微喷口（2 主 + 2 翼根，极细 `r=0.032`）。 | 2 × 肩胛 + 2 × 翼根极细微喷口（受同一 `uThrust` 硬帽 `<= 1.38` 管控） |

#### (5) `forearmStyle`（前臂与拳锋插槽 — 挂于 `leftForearm` / `rightForearm` / `leftFist` / `rightFist`）

| 样式 ID | 轮廓特征与零外部资源几何配方 | `fistGlowMat` 挂载位置（零全身发光） |
|---|---|---|
| `gauntlet` | **100% 复用 v4.x Valkyrie**：流线前臂重护甲 + 外侧 `accent` 臂脊 + 双能量导管 + 饱满重装铁拳 + 4 指节铆钉 + 拳背能量纹 + `silver` 腕环。 | 前臂双导管 + 护指条 + 4 撞击指节 + 拳背核纹 |
| `bracer_blade` | **100% 复用 v4.x Ronin**：流线碳黑前臂甲 + 拉丝暗金外侧臂脊 + 双能量导管 + 重装暗影铁拳 + `accent` 暗金腕环（**严格保真模式下与 v4.x Ronin 顶点完全一致**）。 | 前臂双导管 + 护指条 + 4 撞击指节 + 拳背核纹 |
| `pile_bunker` | **赤铸泰坦重盾打桩臂**：超大口径重装液压护臂 `createBionicLoft`（前臂外径扩增 `1.22x`）+ 小臂外侧**可格挡弧面重防撞盾板** `createThickArcShell` + 沿小臂外脊装配的**机械液压打桩撞针滑轨与重型活塞柱** `createLathePart`（拉丝钢柱在拳背侧延伸，蓄力时热能槽炽燃）+ 巨型重装锻钢方圆铁拳（宽厚撞击面，重拳压迫力拉满）。 | 液压打桩热能导轨槽 + 巨拳正面重型熔岩撞击块 |
| `twin_edge` | **苍刃幻影双刃前臂**：纤细流线贴合小臂护甲 + 小臂外侧前后交错装配的**双联紧凑高频切风臂刃**（长 `0.42m` 贴臂流线刃身，不超出手腕前端 `0.08m`，**绝不破坏拳脚碰撞包围盒与弹反精确接触面！**）+ 轻盈高速碳纤格斗手套拳。 | 双臂刃极细高频刃缘线 + 拳锋能量指节条 |

---

## 3. 四台机体完整预设配置落地明细（`MECHA_ASSEMBLY_PRESETS`）

### 3.1 总览对比矩阵

| 字段 | `valkyrie`（珍珠白女武神） | `ronin`（黑金暗影机） | `titan`（赤铸泰坦） | `phantom`（苍刃幻影） |
|---|---|---|---|---|
| **Codename** | `PEARL STRIKER` | `OBSIDIAN PHANTOM` | `CRIMSON TITAN` | `AZURE PHANTOM` |
| **定位体型** | 标准均衡仿生格斗 | 标准均衡暗影格斗 | 重装宽厚攻城重拳 | 纤细修长极速刺客 |
| **`headStyle`** | `aero_helmet` | `horned_samurai` | `flat_siege` | `sharp_ninja` |
| **`shoulderStyle`** | `sleek_pauldrons` | `layered_blade` | `heavy_bulk` | `wing_fin` |
| **`chestStyle`** | `streamlined` | `angular_core` | `fortress_plate` | `slim_vector` |
| **`spineStyle`** | `titanium_violet` | `gold_crest` | `dual_exhaust` | `thruster_fins` |
| **`forearmStyle`** | `gauntlet` | `bracer_blade` | `pile_bunker` | `twin_edge` |
| **`bodyScale`** | `{ w: 1.00, h: 1.00, d: 1.00 }` | `{ w: 1.00, h: 1.00, d: 1.00 }` | `{ w: 1.22, h: 1.04, d: 1.24 }` | `{ w: 0.90, h: 1.03, d: 0.90 }` |
| **站立总高** | `~3.82m` | `~3.80m`（角尖 `~4.00m`） | `~3.95m`（肩宽 `+22%`） | `~3.92m`（身宽 `-10%`） |
| **主装甲色** | `#dde3ec` 珍珠冷钛白 | `#171b22` 哑光碳黑 | `#5e1d22` 哑光暗钢红 | `#b8c6d8` 冷银钛灰 |
| **肌纤维色** | `#1c2029` 深炭黑 | `#242934` 炭灰 | `#181b21` 工业炭黑 | `#111d36` 深海暗蓝 |
| **边饰色** | `#b0bac9` 绸缎钛银 | `#d4a24c` 拉丝暗金 | `#3a414c` 锻铁重灰 | `#244682` 金属深钴蓝 |
| **核心光缝** | `#b44cff` 电浆紫罗兰 | `#ffaa22` 琥珀金 | `#ff3b30` 熔岩橙红 | `#00e5ff` 量子青 |

---

### 3.2 四机完整 PBR 材质参数与路由明细（零自发光铁律 100% 校验）

#### (1) `valkyrie` — PEARL STRIKER（100% 精确复用 v4.x）

- **部件插槽**：`aero_helmet` / `sleek_pauldrons` / `streamlined` / `titanium_violet` / `gauntlet`
- **`bodyScale`**：`{ width: 1.0, height: 1.0, depth: 1.0 }`
- **`trimRouting`**：`{ pelvisSideSlot: 'accent', beltBuckleSlot: 'primary', trimLineSlot: 'coreEmissive', jointRingSlot: 'silver' }`
- **PBR 色板（与 `mechaPalette.ts` 逐字一致）**：
  - `primary`: `{ hex: 0xdde3ec, metalness: 0.40, roughness: 0.28, clearcoat: 0.26, clearcoatRoughness: 0.14, envMapIntensity: 1.15, bumpScale: 0.013, useDetailMap: false }`
  - `frame`: `{ hex: 0x1c2029, metalness: 0.58, roughness: 0.56, envMapIntensity: 0.88, bumpScale: 0.026 }`
  - `accent`: `{ hex: 0xb0bac9, metalness: 0.76, roughness: 0.25, clearcoat: 0.22, clearcoatRoughness: 0.16, envMapIntensity: 1.26, bumpScale: 0.010 }`
  - `silver`: `{ hex: 0xc8d2e0, metalness: 0.91, roughness: 0.21, envMapIntensity: 1.32 }`
  - `visor`: `{ hex: 0x07090f, metalness: 0.20, roughness: 0.06, clearcoat: 1.0, clearcoatRoughness: 0.03, envMapIntensity: 1.85 }`
  - `coreGlow`: `{ hex: 0xb44cff, baseIntensity: 1.55 }` / `secondaryGlow`: `{ hex: 0x7fd8ff, baseIntensity: 1.35 }`
  - `fistGlow`: `{ restHex: 0x2a2138, activeHex: 0xb44cff, peakHex: 0xe3b3ff, maxIntensity: 2.85 }`
  - `shieldHex`: `0xb44cff` / `bladeGlowHex`: `0xb44cff` / `flameCoreHex`: `0xc87aff` / `flameEdgeHex`: `0x6f28e8`

#### (2) `ronin` — OBSIDIAN PHANTOM（100% 精确复用 v4.x）

- **部件插槽**：`horned_samurai` / `layered_blade` / `angular_core` / `gold_crest` / `bracer_blade`
- **`bodyScale`**：`{ width: 1.0, height: 1.0, depth: 1.0 }`
- **`trimRouting`**：`{ pelvisSideSlot: 'primary', beltBuckleSlot: 'accent', trimLineSlot: 'accent', jointRingSlot: 'accent' }`
- **PBR 色板（与 `mechaPalette.ts` 逐字一致）**：
  - `primary`: `{ hex: 0x171b22, metalness: 0.74, roughness: 0.34, clearcoat: 0.18, clearcoatRoughness: 0.24, envMapIntensity: 1.32, bumpScale: 0.022, useDetailMap: true }`
  - `frame`: `{ hex: 0x242934, metalness: 0.64, roughness: 0.56, envMapIntensity: 0.88, bumpScale: 0.026 }`
  - `accent`: `{ hex: 0xd4a24c, metalness: 0.92, roughness: 0.22, clearcoat: 0.20, clearcoatRoughness: 0.16, envMapIntensity: 1.52, bumpScale: 0.010 }`
  - `silver`: `{ hex: 0x6b7482, metalness: 0.91, roughness: 0.21, envMapIntensity: 1.32 }`
  - `visor`: `{ hex: 0x0b0e14, metalness: 0.20, roughness: 0.06, clearcoat: 1.0, clearcoatRoughness: 0.03, envMapIntensity: 1.85 }`
  - `coreGlow`: `{ hex: 0xffaa22, baseIntensity: 1.55 }` / `secondaryGlow`: `{ hex: 0xe08218, baseIntensity: 1.35 }`
  - `fistGlow`: `{ restHex: 0x3a2d1b, activeHex: 0xff981a, peakHex: 0xffe078, maxIntensity: 2.85 }`
  - `shieldHex`: `0xffaa22` / `bladeGlowHex`: `0xffaa22` / `flameCoreHex`: `0xffc040` / `flameEdgeHex`: `0xd45212`

#### (3) `titan` — CRIMSON TITAN（赤铸泰坦 — 重甲攻城拳手）

- **视觉定位**：重型锻造攻城机甲——宽阔厚实的双层堡垒肩甲、前倾重装防爆胸盾、平顶单槽重盔、双联高压排气管与外挂打桩重盾臂；哑光暗钢红喷砂装甲配工业炭黑肌骨与克制炽烈熔岩橙缝（`#ff3b30`），在雨夜霓虹停机坪上呈现厚重压迫的钢铁巨兽质感。
- **部件插槽**：`flat_siege` / `heavy_bulk` / `fortress_plate` / `dual_exhaust` / `pile_bunker`
- **`bodyScale`**：`{ width: 1.22, height: 1.04, depth: 1.24 }`
- **`trimRouting`**：`{ pelvisSideSlot: 'accent', beltBuckleSlot: 'accent', trimLineSlot: 'coreEmissive', jointRingSlot: 'silver' }`
- **PBR 色板（五大实体甲严格零自发光！）**：
  - `primary`: `{ hex: 0x5e1d22, metalness: 0.66, roughness: 0.44, clearcoat: 0.10, clearcoatRoughness: 0.32, envMapIntensity: 1.10, bumpScale: 0.028, useDetailMap: true }`（重工哑光喷砂暗钢红，低清漆杜绝塑料亮红！）
  - `frame`: `{ hex: 0x181b21, metalness: 0.68, roughness: 0.60, envMapIntensity: 0.82, bumpScale: 0.030 }`（厚重炭黑液压肌骨）
  - `accent`: `{ hex: 0x3a414c, metalness: 0.86, roughness: 0.30, clearcoat: 0.12, clearcoatRoughness: 0.24, envMapIntensity: 1.25, bumpScale: 0.016 }`（冷锻暗枪灰外挂反应甲）
  - `silver`: `{ hex: 0x86909e, metalness: 0.92, roughness: 0.24, envMapIntensity: 1.30 }`（重型打桩活塞与排气箍）
  - `visor`: `{ hex: 0x09080b, metalness: 0.22, roughness: 0.08, clearcoat: 1.0, clearcoatRoughness: 0.04, envMapIntensity: 1.75 }`
  - `coreGlow`: `{ hex: 0xff3b30, baseIntensity: 1.62 }`（熔岩橙红单槽目镜与胸炉深缝）
  - `secondaryGlow`: `{ hex: 0xff7b24, baseIntensity: 1.38 }`（热排气辅助微光）
  - `fistGlow`: `{ restHex: 0x381916, activeHex: 0xff3b30, peakHex: 0xffa852, maxIntensity: 2.85 }`（打桩重拳充能燃爆炽红熔岩！）
  - `shieldHex`: `0xff4530` / `bladeGlowHex`: `0xff3b30` / `flameCoreHex`: `0xff8838` / `flameEdgeHex`: `0xc92018`

#### (4) `phantom` — AZURE PHANTOM（苍刃幻影 — 高速量子刺客）

- **视觉定位**：尖端隐身矢量刺客机甲——纤细修长的猎隼剪影、锐利楔形忍者面甲、上掠翼状切风肩甲、紧凑后掠双推进稳定翼与双刃前臂；冷银钛灰缎面装甲配深海暗蓝肌纤维、金属深钴蓝饰片与极细量子青光缝（`#00e5ff`）。
- **部件插槽**：`sharp_ninja` / `wing_fin` / `slim_vector` / `thruster_fins` / `twin_edge`
- **`bodyScale`**：`{ width: 0.90, height: 1.03, depth: 0.90 }`
- **`trimRouting`**：`{ pelvisSideSlot: 'accent', beltBuckleSlot: 'accent', trimLineSlot: 'coreEmissive', jointRingSlot: 'silver' }`
- **PBR 色板（五大实体甲严格零自发光！）**：
  - `primary`: `{ hex: 0xb8c6d8, metalness: 0.62, roughness: 0.26, clearcoat: 0.28, clearcoatRoughness: 0.14, envMapIntensity: 1.32, bumpScale: 0.012, useDetailMap: false }`（航空冷银钛灰）
  - `frame`: `{ hex: 0x111d36, metalness: 0.56, roughness: 0.52, envMapIntensity: 0.92, bumpScale: 0.022 }`（深海暗蓝高张力肌纤维）
  - `accent`: `{ hex: 0x244682, metalness: 0.84, roughness: 0.24, clearcoat: 0.24, clearcoatRoughness: 0.15, envMapIntensity: 1.38, bumpScale: 0.010 }`（冷峻金属深钴蓝翼片与饰边）
  - `silver`: `{ hex: 0xd4e2f2, metalness: 0.94, roughness: 0.18, envMapIntensity: 1.42 }`（高反光航空铬银关节）
  - `visor`: `{ hex: 0x050b16, metalness: 0.24, roughness: 0.05, clearcoat: 1.0, clearcoatRoughness: 0.03, envMapIntensity: 1.90 }`
  - `coreGlow`: `{ hex: 0x00e5ff, baseIntensity: 1.58 }`（量子青锐利复眼与矢量缝）
  - `secondaryGlow`: `{ hex: 0x6ef3ff, baseIntensity: 1.36 }`（冰青辅光）
  - `fistGlow`: `{ restHex: 0x142838, activeHex: 0x00e5ff, peakHex: 0xb6fbff, maxIntensity: 2.85 }`（双臂刃缘与疾风拳蓄能量子青电！）
  - `shieldHex`: `0x00e5ff` / `bladeGlowHex`: `0x00e5ff` / `flameCoreHex`: `0x4ff2ff` / `flameEdgeHex`: `0x0066e6`

---

## 4. 动作原语（Pose Primitives）泛化兼容策略

### 4.1 架构设计：从 `switch (state.action)` 解耦为「原语注册表 + 节奏/幅度叠加器」

当前 `mechaFactory.ts` 在 `computeTargetPose` 中硬编码了 `switch (act)` 及其中的 `this.id === 'valkyrie'` 分支。v5.0 将姿态解算拆为两层纯数据驱动管线：

```ts
/** 泛化可复用武术动作原语 ID（覆盖全部既有 22 个 ActionState + v5.0 新技能） */
export type PosePrimitiveId =
  | 'idle_stance'        // 综合格斗侧身 22° 护颌律动架势
  | 'locomotion_run'     // 速度驱动动态步法与跑步摆臂
  | 'dash_burst'         // 低伏 35°+ 爆发突进
  | 'combo_jab'          // 左手极速刺拳 Jab
  | 'combo_hook'         // 右手蹬地扭腰 >65° 重勾拳 Cross/Hook
  | 'combo_uppercut'     // 深蹲下潜 28% 爆发冲天上勾拳
  | 'flying_knee'        // 凌厉飞膝 + 超人突刺拳（原 Valkyrie dash_attack）
  | 'low_lunge'          // 贴地猎豹贯拳直刺（原 Ronin dash_attack）
  | 'shoulder_ram'       // 【新增】重甲沉肩蛮牛冲撞（Titan 标志突进）
  | 'spin_kick'          // 360° 腾空回旋鞭腿飞踢
  | 'aerial_slam'        // 高空双拳举顶 Meteor 陨石下砸三点深蹲
  | 'phase_strike'       // 【新增】高速侧切瞬闪双臂刃交叉突刺（Phantom 标志突进）
  | 'fist_clash'         // 双拳硬碰硬弓步死蹬高频角力震颤
  | 'guard'              // 硬派双臂 X 交叉贴面格挡（含受击震退）
  | 'parry_counter'      // 30% 侧身闪头滑步 + 70% 爆步拧腰迎击直拳
  | 'skid_knockback'     // 后仰 25° 双脚跟死踩地面犁地刹车后滑
  | 'ult_charge'         // 深沉马步左探瞄准 + 右拳拉腰后剧烈震颤蓄力
  | 'ult_dash'           // 前倾 35°+ 音速炮弹贯穿冲拳
  | 'shockwave_jab'      // 寸劲震气左快掌/拳风（ranged_light）
  | 'shockwave_straight' // 爆裂冲击波右重拳（ranged_heavy）
  | 'hitstun'            // 受击仰头震退
  | 'armor_break'        // 防御崩解屈膝踉跄震颤
  | 'core_shatter'       // 觉醒爆气咆哮挺胸双拳下压
  | 'ko_collapse';       // 两拍单膝重跪 -> 侧倒阻尼回弹与持续卸力沉地

/** 单原语可调参数修饰器（零代码微调节奏、幅度、重心与镜像！） */
export interface PoseModifier {
  /** 动作进度的非线性节奏重映射（<1 更沉重蓄力偏长，>1 更迅捷爆发提前），默认 1.0 */
  readonly tempoScale?: number;
  /** 相对基础架势的关节角位移倍率（如重甲挥拳更开大合 1.12，刺客更紧致 0.94），默认 1.0 */
  readonly amplitude?: number;
  /** 阻尼追踪刚度倍率（影响 snapLambda：Titan 0.80 显沉重，Phantom 1.25 显凌厉），默认 1.0 */
  readonly snapScale?: number;
  /** 重心高度偏移（m，正值高挑，负值低伏压重心），默认 0.0 */
  readonly pelvisYOffset?: number;
  /** 水平左右镜像（true 时将左右臂、左右腿与 torsoYaw/Roll 镜像翻转，一键派生反向连击！） */
  readonly mirror?: boolean;
}

/** 机甲级动作配置（支持 ActionState 默认映射 + 技能显式 poseId 覆盖） */
export interface MechaAnimProfile {
  /** 呼吸与步法初始相位（替代原 valkyrie=0 / ronin=1.85） */
  readonly idlePhaseOffset: number;
  /** 整机默认质感修饰（控制体型重量感：重甲沉稳、刺客疾速） */
  readonly baseModifier: PoseModifier;
  /** ActionState -> PosePrimitiveId 的可覆盖映射表（只需写与默认表不同之处） */
  readonly actionOverrides?: Partial<Record<ActionState, {
    readonly poseId: PosePrimitiveId;
    readonly modifier?: PoseModifier;
  }>>;
}
```

### 4.2 既有 22 态（19+ 姿态分支）完整兼容映射表

`DEFAULT_ACTION_TO_POSE` 保证任何不传 `poseId` 的旧版 `MechaRenderState` **100% 零改动兼容**：

| 既有 `ActionState` | 默认 `PosePrimitiveId` | `valkyrie` 覆盖 | `ronin` 覆盖 | `titan` 覆盖（示例） | `phantom` 覆盖（示例） |
|---|---|---|---|---|---|
| `idle` | `idle_stance` | 默认 | 默认 | `pelvisYOffset: -0.06`（沉重架势） | `pelvisYOffset: +0.04`（轻盈猫步） |
| `move` | `locomotion_run` | 默认 | 默认 | `amplitude: 0.88, snapScale: 0.82` | `amplitude: 1.08, snapScale: 1.22` |
| `dash` | `dash_burst` | 默认 | 默认 | `shoulder_ram`（沉肩重突进） | `dash_burst`（极低伏 `pelvisYOffset: -0.08`） |
| `melee1` | `combo_jab` | 默认 | 默认 | `combo_jab` (`tempoScale: 0.88, amplitude: 1.08`) | `combo_jab` (`tempoScale: 1.18`) |
| `melee2` | `combo_hook` | 默认 | 默认 | `combo_hook` (`amplitude: 1.14`) | `combo_hook` (`mirror: true, tempoScale: 1.15`) |
| `melee3` | `combo_uppercut` | 默认 | 默认 | `combo_uppercut` (`amplitude: 1.15`) | `phase_strike`（双刃交错斩击收尾） |
| `dash_attack` | `low_lunge` | **`flying_knee`**（原 L2007 分支！） | **`low_lunge`**（原 L2019 分支！） | **`shoulder_ram`**（重肩破防撞击！） | **`phase_strike`**（高速双刃瞬切！） |
| `spin_kick` | `spin_kick` | 默认 | 默认 | `combo_hook`（或慢速重旋踢 `tempoScale: 0.85`） | `spin_kick` (`tempoScale: 1.18, amplitude: 1.08`) |
| `aerial_slam` | `aerial_slam` | 默认 | 默认 | `aerial_slam` (`amplitude: 1.16` 泰山压顶) | `aerial_slam` (`tempoScale: 1.15`) |
| `fist_clash` | `fist_clash` | 默认 | 默认 | 默认（叠加 `poseClashArm` 二骨 IK） | 默认（叠加 `poseClashArm` 二骨 IK） |
| `guard` | `guard` | 默认 | 默认 | `guard`（双盾臂紧收，受击振幅 ×0.65） | `guard` |
| `parry_counter` | `parry_counter` | 默认 | 默认 | 默认 | `parry_counter` (`tempoScale: 1.15`) |
| `skid_knockback` | `skid_knockback` | 默认 | 默认 | 默认 | 默认 |
| `charge_start` | `ult_charge` | 默认 | 默认 | 默认 | 默认 |
| `ult_startup` | `ult_charge` | 默认 | 默认 | 默认 | 默认 |
| `ult_active` | `ult_dash` | 默认 | 默认 | `ult_dash` (`amplitude: 1.15` 熔岩打桩冲拳) | `phase_strike` (`amplitude: 1.18` 量子瞬闪斩) |
| `ranged_light` | `shockwave_jab` | 默认 | 默认 | 默认 | 默认 |
| `ranged_heavy` | `shockwave_straight` | 默认 | 默认 | 默认 | 默认 |
| `hitstun` | `hitstun` | 默认 | 默认 | `amplitude: 0.82`（霸体厚重感） | `amplitude: 1.08` |
| `armor_break` | `armor_break` | 默认 | 默认 | 默认 | 默认 |
| `core_shatter` | `core_shatter` | 默认 | 默认 | 默认 | 默认 |
| `ko` | `ko_collapse` | 默认 | 默认 | 默认（15 部件整身实零接地） | 默认（15 部件整身实零接地） |

> **零代码新技能直驱扩展**：后续 `MechaRenderState` 只需新增两个可选只读字段 `readonly poseId?: PosePrimitiveId` 与 `readonly poseModifier?: PoseModifier`，`computeTargetPose` 按优先级 `state.poseId ?? spec.animProfile.actionOverrides[state.action]?.poseId ?? DEFAULT_ACTION_TO_POSE[state.action]` 查表求值！逻辑侧新增任何技能（例如“镜像左重勾拳”“超高速双刃突刺”“重甲沉肩冲撞”）都**无需修改 `mechaFactory.ts` 一行代码**。

### 4.3 修饰器合成数学规范（确保 `valkyrie` / `ronin` 恒等映射）

当 `modifier` 为默认值 `{ tempoScale: 1, amplitude: 1, snapScale: 1, pelvisYOffset: 0, mirror: false }` 时，下列计算严格为**数学恒等变换**：

1. **进度节奏重映射（`tempoScale`）**：
   $$p' = \text{clamp}\!\left(p^{1 / \text{tempoScale}},\ 0,\ 1\right)$$
   - `tempoScale > 1`（如 `1.18`）：曲线前冲更快、出拳更犀利；
   - `tempoScale < 1`（如 `0.85`）：前摇蓄势更饱满、砸落更具重量感；
   - `tempoScale === 1`：$p' \equiv p$。
2. **幅度缩放（`amplitude`）**：
   - 以基准站姿 `base = createCombatStancePose(bodyScale.height)` 为原点，仅对除 `pelvisYaw`（360° 旋踢整周旋转不可缩放！）外的各旋转量执行：
     $$\theta_{\text{out}} = \theta_{\text{base}} + (\theta_{\text{raw}} - \theta_{\text{base}}) \times \text{amplitude}$$
3. **左右镜像（`mirror: true`）**：
   - 互换 `(rShX, rElX, rFistX) ↔ (lShX, lElX, lFistX)` 与 `(rLegX, rKneeX, rAnkleX) ↔ (lLegX, lKneeX, lAnkleX)`；
   - 互换并取反 `rShY ↔ -lShY`、`rShZ ↔ -lShZ`、`rElY ↔ -lElY`、`rLegZ ↔ -lLegZ`；
   - 取反 `pelvisYaw`, `pelvisRoll`, `torsoYaw`, `torsoRoll`, `headYaw`, `headRoll`。
4. **新增 2 个核心姿态原语关键帧定义**：
   - **`shoulder_ram`（赤铸泰坦沉肩冲撞）**：低伏弓步重心（`pelvisY = 1.54 * sy`），躯干前倾 `pelvisPitch = 0.42`，大幅内拧 `torsoYaw = -0.82` 将厚重左肩盾（或 `mirror` 右肩盾）如攻城锤般顶向正前方 `+Z`，前臂紧贴胸腹收拢防碰撞，后腿蹬直发力爆发。
   - **`phase_strike`（苍刃幻影高速双刃突刺）**：极低流线突进姿态（`pelvisY = 1.62 * sy, pelvisPitch = 0.56`），前 25% 双臂收于腰侧外展双臂刃，后 75% 躯干爆发拧转 `torsoYaw: -0.76 -> +0.92`，双前臂以交错斜切轨迹（右臂前贯 `rShX = -1.58, rElX = -0.10`，左臂顺势上撩 `lShX = -1.26, lShZ = -0.45`）撕裂空气。

---

## 5. 推荐文件拆分结构与回归验收门禁

### 5.1 推荐模块目录结构（零破坏既有导出）

```text
src/art/
  materials/
    mechaPalette.ts         # 改为消费 MechaPaletteSpec，保留 createMechaMaterialSet(idOrSpec, textures) 与 MECHA_PALETTES 向后兼容导出
  assembly/
    types.ts                # MechaAssemblySpec / HeadStyle / ShoulderStyle / ... / PosePrimitiveId
    presets.ts              # MECHA_ASSEMBLY_PRESETS: valkyrie / ronin / titan / phantom
    primitives.ts           # 6 个外法线几何原语 + PartCollector（从 mechaFactory.ts 抽离复用）
    headBuilders.ts         # 4 种 headStyle 注册表
    torsoBuilders.ts        # 4 种 chestStyle + 4 种 spineStyle 注册表
    limbBuilders.ts         # 4 种 shoulderStyle + 4 种 forearmStyle + 仿生双腿/战靴
    posePrimitives.ts       # 24 种 PosePrimitiveId 注册表 + PoseModifier 合成器
  mechaFactory.ts           # 仅保留 MechaRig 装配编排、IK/BVH 弹反碰撞、精确接地与 IMechaRig 工厂入口
```

> **向后兼容导出保障**：`createMechaRig(idOrSpec: MechaId | MechaAssemblySpec, textures)` 保持原函数名与位置不变；传入 `'valkyrie'` 或 `'ronin'` 自动查 `MECHA_ASSEMBLY_PRESETS` 装配，调用方（`src/art/index.ts` 等）**零修改即可无缝编译运行**。

### 5.2 自动化回归与视觉质量验收门禁（Checklist）

1. **零回归几何快照门禁（`valkyrie` / `ronin`）**：
   - 重构前后分别导出 `valkyrie` 与 `ronin` 全部 15 骨骼 Mesh 的总顶点数、三角面数、局部 AABB（精度 `1e-5m`）与 6 处 `getSocketWorldPos` 坐标，差异必须严格为 **`0`**。
2. **零自发光铁律门禁（全 4 机 × 全状态）**：
   - 遍历 `valkyrie` / `ronin` / `titan` / `phantom` 在 `idle / hitstun / overdrive / overclocked / phaseTwo / charge_start / ult_active / ko` 状态下调用 `updatePose`，断言 `armorMaterials` 全部满足 `emissiveIntensity === 0.0` 且 `emissive.getHex() === 0x000000`。
3. **零材质告警门禁**：
   - 拦截 `console.warn`，构造全部 4 台机甲时不得出现任何 `THREE.Material: parameter '...' has value of undefined` 警告。
4. **多体型物理接地与弹反无穿模门禁（`titan` × `phantom`）**：
   - 对 `titan`（宽 1.22x）与 `phantom`（宽 0.90x）执行 `idle / move / fist_clash / ko` 接地检测：`Math.abs(minY - 0.0001) < 0.002`；
   - 执行 `alignParryContact(titanRig, phantomRig, { blend: 1.0, ... })`，验证双拳真实三角面最小间距 `exactGap >= surfaceClearance` 且无异常臂肘翻转。
5. **性能预算门禁**：
   - 单台机甲合批后总 Draw Call `<= 38`（15 骨骼 × 平均 ~2.4 材质槽），热循环 `updatePose` 零临时 `THREE.Vector3` / `BufferGeometry` 分配，`dispose()` 完整释放全部几何体与材质。
