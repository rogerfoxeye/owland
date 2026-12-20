# v5.0 程序架构专项：数据驱动机甲与技能注册表蓝图（零行为漂移）

> **文档状态**：Architecture Blueprint v5.0（只读审计全量 `src/` 代码后产出，零过度设计，面向可直接落地与多线零冲突并行开发）  
> **核心目标**：彻底解耦机甲原型身份 (`MechaId`) 与对战席位身份 (`MatchSlot`)，建立强类型静态注册表 (`skills.ts` / `mechas.ts` / `validator.ts`)、通用冲击帧 Shader 与动态 CSS 主题，实现**任意两台机甲（含对调与镜像战）无缝开战**、**新增机甲零改引擎/Shader/UI**、且 **`valkyrie vs ronin` 逐字段零行为漂移**。

---

## 1. 核心架构原则与范式转换

### 1.1 四条工程铁律
1. **零过度设计**：不引入重型 ECS、节点图编辑器或运行时脚本解释器；保持现有 60Hz 确定性固定步长主循环 + 零 GC 对象池 VFX + 程序化 PBR 机甲骨架。
2. **零外部网络请求，天然 JSON 友好**：配置全部以纯数据 TypeScript 常量模块导出（`src/config/skills.ts`、`src/config/mechas.ts`），不含函数闭包或 Three.js 实例引用；日后如需外置 JSON/热更，仅需替换导出加载层即可零改消费者。
3. **身份彻底解耦（`MechaId` ≠ `MatchSlot`）**：
   - **`MatchSlot = 'p1' | 'p2'`** —— 标识**一场对局中的左/右席位**（1号机席位 / 2号机席位）。一切 **per-combatant 运行时状态、3D Rig 实例、VFX 拖尾/蓄力通道、音频蓄力句柄、HUD 面板、结算统计槽位、导演镜头焦点** 必须以 `MatchSlot` 索引！
   - **`MechaId = string`** —— 标识**机甲配置原型 ID**（如 `'valkyrie'`、`'ronin'`、`'titan'`）。仅用于查表 `MECHA_REGISTRY[mechaId]` 获取数值、技能表、外观装配规格与配色。
   - **为什么必须解耦**：若继续以 `Record<MechaId, ...>` 存储运行时槽位，镜像战（如 `titan vs titan`）必然在 `art.rigs`、`kungFu`、`vfx.slashTrails`、`vfx.chargeVisuals`、`audio.telegraphHandles`、`MatchResult.stats` 六处同时发生键碰撞，导致双机共用一套模型/残影/血条/战绩！
4. **严格向后兼容与零漂移**：
   - 保留 `DEFAULT_P1_MECHA_ID = 'valkyrie'`、`DEFAULT_P2_MECHA_ID = 'ronin'` 作为默认对阵；
   - `valkyrie` 与 `ronin` 的全部数值、帧时、色值、AI 权重在注册表中 1:1 等价映射，保证 `valkyrie vs ronin` 逐字段零漂移、像素级同色。

### 1.2 系统分层与数据流

```mermaid
flowchart LR
  subgraph Config["src/config/ (纯数据强类型真源)"]
    SK["skills.ts<br/>SKILL_REGISTRY"]
    MC["mechas.ts<br/>MECHA_REGISTRY"]
    BL["balance.ts<br/>全局赛制/物理/打击感规则"]
    VL["validator.ts<br/>validateRegistries()"]
    SK --> VL
    MC --> VL
  end

  subgraph Runtime["src/core/ (以 MatchSlot='p1'|'p2' 驱动)"]
    BE["BattleEngine<br/>通用技能执行器 + 物理"]
    AI["MechaAI<br/>读 aiProfile + skillIds"]
    DC["DirectorCamera<br/>按 MatchSlot 追踪/特写"]
    BE <--> AI
    BE --> DC
  end

  subgraph ArtUI["src/art/ & src/ui/ (零硬编码机甲名)"]
    MF["mechaFactory + mechaPalette<br/>读 assembly + palette"]
    RP["RenderPipeline<br/>uImpactAccent + uImpactAngle"]
    VX["vfxManager / audioEngine<br/>通道键改 MatchSlot"]
    HUD["HudOverlay + styles.css<br/>注入 --unit-* 变量"]
  end

  MC --> BE
  SK --> BE
  SK --> AI
  MC --> MF
  MC --> RP
  MC --> HUD
  BE --> VX
  BE --> HUD
```

---

## 2. 现有代码硬编码耦合全量审计（逐文件精确行号）

经只读审计全部目标文件，共定位 **11 个文件** 的 `valkyrie / ronin` 强绑定点：

| 文件 | 关键行号 | 当前硬编码耦合问题 | v5.0 解耦方案 |
|---|---|---|---|
| `src/types/game.ts` | L20, L229-233, L270, L361, L414, L448, L518, L532, L604, L666, L687-689 | `MechaId = 'valkyrie' \| 'ronin'`；`IArtContext.rigs`、`MatchResult.stats`、`IVfxManager`、`DirectorCameraEvent` 均用 `MechaId` 当运行时槽位键 | `MechaId = string`；新增 `MatchSlot = 'p1' \| 'p2'` 与 `MatchupConfig`；运行态/通道键统一为 `MatchSlot`，实体同时携带 `slot` + `mechaId` |
| `src/config/balance.ts` | L11, L208, L229-232, L642, L1075-1105, L1380-1446 | 重复声明 `MechaId`；`spawnPositions` / `MECHA_CONFIGS` / `KUNG_FU_DAMAGE_CONFIG` / `AI_CONFIG` 按 `valkyrie/ronin` 硬编码 | `spawnPositions` 改按 `MatchSlot`（`p1: -5.2`, `p2: +5.2`）；机甲个体数值/招式伤害/AI 性格迁入 `mechas.ts` + `skills.ts`（`balance.ts` 仅留全局赛制/物理/打击感表） |
| `src/core/DirectorCamera.ts` | **L813, L1239, L1253-1256, L1299, L1405-1406, L1610** | **致命 Bug**：`input.winnerId === 'valkyrie' ? input.p1 : input.p2`、`event.focusUnit === 'valkyrie' ? input.p1 : input.p2`、大招风格 `hero.id === 'valkyrie'` 把 `p1` 绑死 `valkyrie`！对调或镜像战会锁错镜头与冲击帧色！ | 全部改按 `slot: MatchSlot`（`winnerSlot === 'p1' ? input.p1 : input.p2`、`event.focusSlot === 'p1' ? input.p1 : input.p2`）；大招冲击帧色/斜角直接读 `event.impactAccentHex / impactAngleRad` 或 `MECHA_REGISTRY[hero.id]` |
| `src/core/BattleEngine.ts` | L79-111, L251-254, L287-289, L569, L664-667, L1315-1334, L1381-1382, L2184, L3375, L3565-3733, L3936-3937 | `V4_MECHA_META` 写死双机；`kungFu` / `phase2SteamTimers` / `rigs` / `stats` / `winner` 均以 `valkyrie/ronin` 为键；招式帧时/位移/伤害散落在各 `start*` 方法内 | `BattleEngine` 构造接收 `matchup: MatchupConfig = DEFAULT_MATCHUP`；所有内部表改 `Record<MatchSlot, ...>`；招式参数统一查 `SKILL_REGISTRY` 与 `MECHA_REGISTRY` |
| `src/core/MechaAI.ts` | L45, L55, L66, **L254-256**, L322-323, L374-450 | L254-256 写死 `m.id === 'valkyrie' ? 0.35 : 0.33` 防御权重；招式距离/概率硬编码在 `thinkAI` | `getUnitKungFu(slot: MatchSlot)`；防御权重与技能筛选直接消费 `m.def.aiProfile` 与 `m.def.skillIds` 对应 `SkillDef.rangeMin/Max & aiWeight` |
| `src/art/index.ts` | L48-52, L78-79, L92-93 | `rigs: Record<MechaId, IMechaRig>` 写死创建 `valkyrie` 和 `ronin` | `createArtContext(container, camera, initialQuality, matchup = DEFAULT_MATCHUP)`；`rigs: Record<MatchSlot, IMechaRig>`；新增 `rebuildMatchup(matchup)` 支持局间换机 |
| `src/art/materials/mechaPalette.ts` & `mechaFactory.ts` | `mechaPalette.ts` L33-64, L103-118；`mechaFactory.ts` L742-1726 (`isRonin`) | `MECHA_PALETTES` 与 `isRonin` 硬分支决定材质金属度、头角/面罩、饰条配色 | `createMechaMaterialSet(def.palette)` 纯数据驱动（含 `metalness / roughness / clearcoat / useArmorDetailMap`）；`createMechaRig(def, textures)` 按 `def.assembly: MechaAssemblySpec` 装配部件 |
| `src/art/scene/RenderPipeline.ts` | L23-29, L34-45, L170-213, L403-423, L494-517 | 冲击帧 Shader 仅支持 4 个写死枚举分支 (`bw_invert / violet_black / gold_black / crimson_flash`)，新增第 3 台机甲必须改 GLSL | 新增 `uniform vec3 uImpactAccent` + `uniform float uImpactAngle` + `uImpactMode = 5.0` 通用分支；保留 1..4 枚举向后兼容与像素等价 |
| `src/art/vfxManager.ts` | L2604-2699, L2919-2920, L3033, L3247-3255, L3956-4167 | `slashTrails / chargeVisuals / lastAfterimagePos` 按 `valkyrie/ronin` 硬建两份；颜色回退判断 `unitId === 'valkyrie'` | 三张 per-unit 通道表全部改为 `Record<MatchSlot, ...>`；颜色完全使用入参 `colorHex`（默认回退中性冷白 `0xd8e4ff`，绝不判断机甲 ID） |
| `src/art/audioEngine.ts` | L1641-1700 | `telegraphHandles: Map<MechaId, ...>` 若镜像战共用同一 `MechaId`，后发者会误停先发者的蓄力音！ | 改为 `Map<MatchSlot, TelegraphHandle>`，按席位隔离 |
| `src/ui/HudOverlay.ts` & `src/ui/styles.css` | `HudOverlay.ts` L54-92, L223-224, L920-967, L1312-1313；`styles.css` L7-14, L207-669 | `V4_UNIT_DISPLAY` / `V43_ULT_META` 写死双机；大招角标与战报按 `'valkyrie'/'ronin'` 判定；CSS 写死 `--p1-*` / `--p2-*` | 名称/大招名/色值全部从 `MatchHudSnapshot`（由 `MECHA_REGISTRY` 填入）读取；CSS 统一为 `--unit-*` 变量，由 `HudOverlay` 按席位动态注入 |

---

## 3. 核心契约重构设计

### 3.1 `MatchSlot` 与 `MechaId` 彻底解耦（`src/types/game.ts`）

```ts
/** 机甲原型配置 ID（指向 MECHA_REGISTRY 键，不再写死字面量联合） */
export type MechaId = string;

/** 战场对局席位：p1 = 左侧 1 号席，p2 = 右侧 2 号席（支持任意镜像战与对调） */
export type MatchSlot = 'p1' | 'p2';

export const DEFAULT_P1_MECHA_ID: MechaId = 'valkyrie';
export const DEFAULT_P2_MECHA_ID: MechaId = 'ronin';

export interface MatchupConfig {
  readonly p1: MechaId;
  readonly p2: MechaId;
}

export const DEFAULT_MATCHUP: MatchupConfig = {
  p1: DEFAULT_P1_MECHA_ID,
  p2: DEFAULT_P2_MECHA_ID,
};
```

**关键结构体最小演进（向后兼容旧字段，消除全部镜像战冲突）**：
1. `MechaRenderState` / `MechaHudState` / `MechaMatchStats`：新增 `readonly slot: MatchSlot;`（保留 `readonly id: MechaId;` 作为原型 ID）；`MechaHudState` 新增只读展示与主题透传字段（`displayName`, `themeCss`, `ultMoveName`, `ultMoveSubName`），使 `HudOverlay` 彻底无须写死字典。
2. `MatchResult`：
   ```ts
   export interface MatchResult {
     readonly winnerSlot: MatchSlot;
     readonly loserSlot: MatchSlot;
     readonly winner: MechaId;  // 胜者机甲原型 ID（保留向后兼容）
     readonly loser: MechaId;   // 败者机甲原型 ID
     readonly reason: MatchEndReason;
     readonly duration: number;
     readonly seed: number;
     /** v5.0 主索引：按席位存储战绩，镜像战零碰撞 */
     readonly slotStats: Readonly<Record<MatchSlot, MechaMatchStats>>;
     /** 兼容旧调用方（非镜像战时映射两台机甲 ID；镜像战时退化为 winner 统计） */
     readonly stats: Readonly<Record<string, MechaMatchStats>>;
   }
   ```
3. `DirectorCameraEvent`：新增 `readonly focusSlot: MatchSlot; readonly otherSlot: MatchSlot;`（以及可选 `readonly impactAccentHex?: number; readonly impactAngleRad?: number;`），保留 `focusUnit / otherUnit` 只读信息。`DirectorCameraFrameInput` 新增 `readonly winnerSlot: MatchSlot | null; readonly ultTelegraphSlot?: MatchSlot | null;`。
   - **直接修复 `DirectorCamera.ts` 3 处绑定 Bug**：
     - `L813` 结算机位：`const winner = input.winnerSlot === 'p1' ? input.p1 : input.p2;`
     - `L1239 / L1253-1256 / L1299` 预兆焦点：`focusSlot: MatchSlot = 'p1' | 'p2'`，`p1Weight = this.telegraphFocusSlot === 'p1' ? 0.5 + bias : 0.5 - bias;`
     - `L1405-1406` 分镜主角：`const hero = event.focusSlot === 'p1' ? input.p1 : input.p2; const other = event.focusSlot === 'p1' ? input.p2 : input.p1;`
     - `L1610` Stage C 裂屏冲击帧：直接将 `heroDef.ultImpactAccent` + `heroDef.ultImpactAngle` 透传给 `pendingImpactFrame`，彻底删除 `hero.id === 'valkyrie' ? 'violet_black' : 'gold_black'`！
4. `IArtContext` / `IVfxManager` / `IAudioEngine`：
   - `IArtContext.rigs: Record<MatchSlot, IMechaRig>`，并新增可选 `setMatchup?(matchup: MatchupConfig): void`（供选人换机无缝重建双 Rig 并挂回 `scene`）。
   - `IVfxManager`：`updateSlashTrail / clearSlashTrail / updateChargeEffect / clearChargeEffect / spawnAfterimage / spawnUltBurst` 首参类型改为 `slot: MatchSlot`。
   - `IAudioEngine`：`startUltTelegraphCharge(slot: MatchSlot, durationSec?: number)`、`stopUltTelegraphCharge(slot?: MatchSlot)`。

### 3.2 `RenderPipeline.ts` 通用数据驱动冲击帧（零改 Shader）

在 `src/types/game.ts` 中扩展（100% 兼容旧枚举）：
```ts
export type ImpactFrameStyle =
  | 'none'
  | 'bw_invert'
  | 'violet_black'
  | 'gold_black'
  | 'crimson_flash'
  | 'custom_accent';

export interface ImpactFrameOverride {
  /** 主题强调色 24-bit HEX（如 0x22d3ee） */
  readonly accentHex: number;
  /** 一文字斜斩倾角（弧度，默认 -0.38 rad ≈ -22°） */
  readonly angleRad?: number;
}
```
在 `RenderPipeline.ts` 中最小改动：
1. **新增 2 个 Uniform**：
   - `uImpactAccent: { value: new THREE.Color(0xb44cff) }`
   - `uImpactAngle: { value: -0.38 }`
2. **新增 `IMPACT_MODE_MAP.custom_accent = 5`**，并保持 `triggerImpactFrame(style, durationSec = 0.068, override?: ImpactFrameOverride)` 向后兼容：
   - 若传入 `override`（或 `style === 'custom_accent'`），设置 `uImpactMode = 5.0`、`uImpactAccent.setHex(override.accentHex)`、`uImpactAngle = override.angleRad ?? -0.38`；
   - 若仍传旧枚举 `'violet_black' / 'gold_black' / 'crimson_flash' / 'bw_invert'`，走原 `1..4` 分支，**像素输出 100% 比特级一致**！
3. **GLSL `uImpactMode > 4.5` 通用分支（~10 行）**：
   ```glsl
   vec3 customInk = vec3(0.008, 0.008, 0.012) + uImpactAccent * 0.014;
   vec3 customHot = mix(uImpactAccent, vec3(0.98, 0.99, 1.0), 0.80);
   vec2 slashNorm = vec2(-sin(uImpactAngle), cos(uImpactAngle));
   vec2 scar = oneStrokeSlashScar(centered, slashNorm, uImpactPhase, 5.0);
   float silMask = clamp(hiSil * 0.92 + lines * 0.62, 0.0, 1.0);
   impactCol = mix(customInk, mix(uImpactAccent, customHot, hotCore), silMask);
   impactCol = mix(impactCol, uImpactAccent * 1.12, scar.y * 0.88);
   impactCol = mix(impactCol, customHot, scar.x);
   ```
   > **安全红线保留**：`hiSil = smoothstep(0.54, 0.72, luma)`、`customInk` 亮度 `< 0.03`、混色上限 `0.82`，任何合法 RGB 强调色均自动满足“暗墨黑底占比 ≥ 75% · 无全屏白闪”防眩晕铁律！

### 3.3 `styles.css` & `HudOverlay.ts` 动态主题注入（零改 CSS 换肤）

1. **`styles.css` 改造**：
   - `.unit-slot.p1` / `.unit-slot.p2` 仅保留**左右布局镜像**（`flex-direction`、`text-align`、`border-left` vs `border-right`、`transform-origin`）；
   - 所有颜色引用统一改为局部 CSS 变量：
     - `--unit-primary`（主装甲金属底色）
     - `--unit-accent`（高饱和电弧主题色，如 `#b44cff` / `#ff981a`）
     - `--unit-accent-soft`（浅辉光辅色，如 `#c084fc` / `#ffaa22`）
     - `--unit-accent-rgb`（逗号分隔 RGB 供 `rgba(var(--unit-accent-rgb), 0.35)` 使用）
     - `--unit-glow`（血条/连击/边框霓虹色）
     - `--unit-deep`（深色渐变尾色，如 `#7c3aed` / `#9a5b13`）
   - 在 `:root` 中为 `.unit-slot.p1` / `.unit-slot.p2` 保留当前 `valkyrie` / `ronin` 精确同值作为静态默认值兜底，避免首帧闪白。
2. **`HudOverlay.ts` 动态注入**：
   - 缓存 `lastThemeId: Record<MatchSlot, MechaId>`；当 `snap.p1.id` 或 `snap.p2.id` 变化（含开局、对调、镜像战、换机）时，仅触发一次 `applySlotTheme(slotEl, hudState.themeCss)` 写入 6 个 `--unit-*` CSS 变量并刷新标题/代号文本；
   - `ultMoveStamp` 同理直接写入 `casterHud.themeCss` 的 `--unit-accent` / `--unit-accent-rgb` 与 `snap.ultMoveName`，彻底删除 `V4_UNIT_DISPLAY`、`V43_ULT_META` 与 `caster === 'valkyrie'` 判断；
   - 结算战报面板改为读取 `res.slotStats.p1` 与 `res.slotStats.p2`，表头显示 `1号机 · ${p1Name}` 与 `2号机 · ${p2Name}`，镜像战（如 `铁岳 vs 铁岳`）清晰可辨！

---

## 4. 统一配置文件 Schema 与注册表规范

> 全部位于 `src/config/`，**零 Three.js 依赖**，可被浏览器、Node.js 仿真脚本与单元测试直接导入。

### 4.1 `src/config/skills.ts` —— 技能注册表 (`SKILL_REGISTRY`)

```ts
export type SkillCategory =
  | 'combo_melee'     // 贴身连拳段 (melee1 / melee2 / melee3)
  | 'dash_attack'     // 突进重拳
  | 'special_spin'    // 旋风飞踢 / 横扫类特技
  | 'special_aerial'  // 凌空跃击 / 下砸类特技
  | 'clash'           // 双拳角力 / 拼招
  | 'ultimate';       // 终极蓄力爆拳 / 必杀技

/** 对接 mechaFactory.ts 骨骼动作状态机，严格受控枚举防写错 */
export type SkillPoseId =
  | 'melee1'
  | 'melee2'
  | 'melee3'
  | 'dash_attack'
  | 'spin_kick'
  | 'aerial_slam'
  | 'fist_clash'
  | 'ult_active';

export type HitstopKey =
  | 'lightHit'
  | 'mediumHit'
  | 'heavyHit'
  | 'aerialSlam'
  | 'parryCounter'
  | 'ultimateHit';

export type VfxPresetId =
  | 'jab_sparks'
  | 'hook_sparks'
  | 'uppercut_launch'
  | 'dash_fist'
  | 'spin_kick_ring'
  | 'aerial_slam_crater'
  | 'fist_clash_burst'
  | 'ult_plasma_rift'
  | 'ult_solar_meteor'
  | 'ult_generic_rift';

export type SfxPresetId =
  | 'melee_swing'
  | 'melee_hit'
  | 'dash_boost'
  | 'laser_fire'
  | 'ult_startup'
  | 'ult_beam'
  | 'explosion_big';

export interface SkillDef {
  readonly id: string;
  readonly name: string;
  readonly category: SkillCategory;
  readonly poseId: SkillPoseId;
  /** 动作总时长 (s)，必须 > 0 */
  readonly duration: number;
  /** 起手前摇时长 (s)，用于威胁预警与弹反窗口计算，满足 0 <= windupSec <= hitAtSec */
  readonly windupSec: number;
  /** 主判定命中时刻 (s)，满足 windupSec <= hitAtSec <= duration */
  readonly hitAtSec: number;
  /** 多段命中时刻表 (s，可选，如 2~3 段连踢/连砸；为空时仅在 hitAtSec 判 1 次) */
  readonly multiHitTimes?: readonly number[];
  /** 有效释放/命中距离窗 (m) */
  readonly rangeMin: number;
  readonly rangeMax: number;
  /** 基础伤害（主装甲基准，受 Overdrive/破盾易伤等全局规则修饰） */
  readonly damage: number;
  /** 对护盾伤害倍率 */
  readonly shieldMultiplier: number;
  /** 护盾穿透直伤比例 [0, 1] */
  readonly shieldPierceRatio: number;
  /** 击退距离 (m) */
  readonly knockback: number;
  /** 触发双脚犁地火星滑行的强度（0 = 不触发犁地滑行；>0 = 犁地滑行距离系数，如 1.0~1.35） */
  readonly skidPower: number;
  /** 关联 COMBAT_FEEL_CONFIG 中的顿帧/慢放/顿震配置键 */
  readonly hitstopKey: HitstopKey;
  /** 招式独立冷却 (s) */
  readonly cooldown: number;
  /** 推进槽 / 体力消耗 (Boost) */
  readonly staminaCost: number;
  /** 突进/前冲速度 (m/s，0 = 原地出拳) */
  readonly dashSpeed: number;
  /** 凌空峰值高度 (m，0 = 地面招式；如 spin_kick=1.8, aerial_slam=4.2) */
  readonly airApex: number;
  readonly vfxPreset: VfxPresetId;
  readonly sfxPreset: SfxPresetId;
  /** AI 选招基础权重 (>= 0)，最终乘以 MechaAiProfile 偏好系数 */
  readonly aiWeight: number;
  /** 可选扩展：连段索引 (1|2|3)、必杀蓄力定格时长 (默认 1.15s)、破盾/举盾穿伤等 */
  readonly comboStep?: 1 | 2 | 3;
  readonly lungeDistance?: number;
  readonly hitstunSec?: number;
  readonly ultFreezeSec?: number;
  readonly guardDamageReduction?: number;
}

export const SKILL_REGISTRY: Readonly<Record<string, SkillDef>> = { /* ... */ };
```

**`valkyrie` / `ronin` 零漂移首批技能注册清单**（直接对齐现行 `KUNG_FU_DAMAGE_CONFIG` 与 `BattleEngine.ts` 帧数据）：
- `valkyrie`: `valk_jab` (13), `valk_hook` (17), `valk_uppercut` (34), `valk_dash_fist` (19), `valk_spin_kick` (30, `airApex: 1.8`), `valk_aerial_slam` (43, `airApex: 4.2`), `valk_ult_plasma_rift` (250, `ultFreezeSec: 1.15`, `skidPower: 1.35`)
- `ronin`: `ronin_jab` (11), `ronin_hook` (15), `ronin_uppercut` (32), `ronin_dash_fist` (17), `ronin_spin_kick` (28, `airApex: 1.8`), `ronin_aerial_slam` (40, `airApex: 4.2`), `ronin_ult_solar_meteor` (240, `ultFreezeSec: 1.15`, `skidPower: 1.35`)
- 公共拼招：`shared_fist_clash` (`category: 'clash'`, `poseId: 'fist_clash'`, `duration: 0.80`)

### 4.2 `src/config/mechas.ts` —— 机甲注册表 (`MECHA_REGISTRY`)

```ts
export type MechaArchetype = 'striker' | 'brawler' | 'assassin' | 'juggernaut';

/** 声明式程序化机甲组装规格（彻底取代 mechaFactory.ts 内 `isRonin` 布尔分叉！） */
export interface MechaAssemblySpec {
  /** 机身整体缩放（默认 1.0，范围 [0.85, 1.25]） */
  readonly bodyScale: number;
  /** 肩宽与躯干厚实度倍率（默认 1.0） */
  readonly shoulderWidthScale: number;
  /** 头盔风格：aero_visor = 封闭航空玻璃面罩；horned_samurai = 双后掠锐角头盔；heavy_helm = 重装坦盾头盔；cyber_crest = 棱脊光冠 */
  readonly headStyle: 'aero_visor' | 'horned_samurai' | 'heavy_helm' | 'cyber_crest';
  /** 肩甲形态 */
  readonly shoulderStyle: 'sleek_blade' | 'angular_pauldron' | 'bulwark_block';
  /** 拳套造型 */
  readonly gauntletStyle: 'knuckle_sleek' | 'heavy_iron' | 'pile_bunker';
  /** 躯干/大腿细饰条取色槽位（取代 isRonin ? 'accent' : 'coreEmissive'） */
  readonly trimSlot: 'accent' | 'coreEmissive';
  /** 背部脊椎取色槽位 */
  readonly spineSlot: 'accent' | 'silver';
  /** 主装甲材质物理参数（零自发光铁律仍由 mechaPalette.ts 硬锁定） */
  readonly armorFinish: {
    readonly metalness: number;
    readonly roughness: number;
    readonly clearcoat: number;
    readonly clearcoatRoughness: number;
    readonly envMapIntensity: number;
    readonly bumpScale: number;
    readonly useDetailMap: boolean;
  };
}

export interface MechaStatsDef {
  readonly height: number;
  readonly maxHp: number;
  readonly maxShield: number;
  readonly shieldRegenRate: number;
  readonly moveSpeed: number;
  readonly dashDistance: number;
  readonly dashDuration: number;
  readonly dashInvincibleSec: number;
  readonly dashCooldown: number;
  readonly dashBoostCost: number;
  readonly phaseStealth: boolean;
  readonly parryCounterDamage: number;
  readonly meleeComboCooldown: number;
}

export interface MechaAiProfile {
  readonly preferredRangeMin: number;
  readonly preferredRangeMax: number;
  readonly attackCadenceMinSec: number;
  readonly attackCadenceMaxSec: number;
  /** 反应防御三项基础权重（直接取代 MechaAI.ts L254-256 的 m.id === 'valkyrie'） */
  readonly defenseWeights: {
    readonly dodge: number;
    readonly parry: number;
    readonly guard: number;
  };
  readonly defenseLeadSec: {
    readonly dodge: number;
    readonly parry: number;
  };
  readonly aggression: number;
  readonly aerialTendency: number;
  readonly spinKickTendency: number;
  readonly phase2ParryBonus: number;
}

export interface MechaThemeCss {
  readonly primary: string;     // --unit-primary
  readonly accent: string;      // --unit-accent (如 #b44cff / #ff981a)
  readonly accentSoft: string;  // --unit-accent-soft (如 #c084fc / #ffaa22)
  readonly accentRgb: string;   // --unit-accent-rgb (如 "180, 76, 255")
  readonly glow: string;        // --unit-glow
  readonly deep: string;        // --unit-deep
}

export interface MechaDef {
  readonly id: MechaId;
  readonly codename: string;         // 如 'PEARL STRIKER'
  readonly displayName: string;      // 如 '珍珠女武神'
  readonly archetype: MechaArchetype;
  readonly stats: MechaStatsDef;
  readonly aiProfile: MechaAiProfile;
  readonly assembly: MechaAssemblySpec;
  readonly palette: MechaPaletteColors; // 复用 src/art/materials/mechaPalette.ts 既有色板结构（移至 types/game.ts 共享）
  readonly themeCss: MechaThemeCss;
  /** 该机甲装配的全部技能 ID，均须存在于 SKILL_REGISTRY */
  readonly skillIds: readonly string[];
  /** 大招中文四字招式角标与英文副标 */
  readonly ultMoveName: string;
  readonly ultMoveSubName: string;
  readonly ultCnTitle: string;
  /** 大招 68ms 裂屏冲击帧通用主题色与一文字斜斩倾角（零改 Shader！） */
  readonly ultImpactAccent: number;
  readonly ultImpactAngle: number;
  /** 可选旧枚举提示（valkyrie='violet_black', ronin='gold_black'；新机甲默认 'custom_accent'） */
  readonly ultImpactLegacyStyle?: ImpactFrameStyle;
}

export const MECHA_REGISTRY: Readonly<Record<MechaId, MechaDef>> = { /* valkyrie, ronin, ... */ };
```

### 4.3 `src/config/validator.ts` —— 注册表强校验器 (`validateRegistries`)

在应用启动（`src/main.ts` 开发/构建期首行）以及 Node/CI 验收脚本中统一调用 `validateRegistries()`，返回校验报告或在非法时抛出含中文定位信息的 `RegistryValidationError`：

| # | 校验项 | 精确断言规则 | 中文错误示例 |
|---|---|---|---|
| 1 | ID 键名一致 | `skill.id === key`、`mecha.id === key`、非空字符串 | `[技能表] 键名 "titan_slam" 与 skill.id "slam" 不一致` |
| 2 | 技能引用存在 | `mecha.skillIds` 全部存在于 `SKILL_REGISTRY`，且去重无重复 | `[机甲表] 机甲 "titan" 引用了不存在的技能ID "unknown_kick"` |
| 3 | 必备技能完备 | 每台机甲至少拥有 `combo_melee` (step 1/2/3) 与 1 个 `ultimate` | `[机甲表] 机甲 "titan" 缺少 category="ultimate" 必杀技能` |
| 4 | 合法枚举集合 | `poseId ∈ VALID_POSE_IDS`、`hitstopKey ∈ COMBAT_FEEL_CONFIG`、`vfxPreset ∈ VALID_VFX_PRESETS`、`sfxPreset ∈ VALID_SFX_PRESETS` | `[技能表] 技能 "titan_slam" 使用了非法 poseId "flying_laser"` |
| 5 | 时间轴合法与防除零 | `duration > 0`、`0 <= windupSec <= hitAtSec <= duration`、`cooldown >= 0`、`staminaCost >= 0`、`airApex >= 0` | `[技能表] 技能 "titan_slam" 的 hitAtSec(0.9) 超出 duration(0.7)` |
| 6 | 多段命中单调合法 | 若存在 `multiHitTimes`：非空、严格递增、所有元素在 `(0, duration]` 内 | `[技能表] 技能 "titan_combo" 的 multiHitTimes 存在非递增或越界时刻` |
| 7 | 伤害与距离合法 | `damage >= 0`、`shieldMultiplier >= 0`、`0 <= shieldPierceRatio <= 1`、`0 <= rangeMin <= rangeMax`、`aiWeight >= 0` | `[技能表] 技能 "titan_slam" 的 rangeMin(6) > rangeMax(4)` |
| 8 | 机甲属性防除零 | `maxHp > 0`、`maxShield > 0`、`moveSpeed > 0`、`dashDuration > 0`、`bodyScale ∈ [0.85, 1.25]`、`defenseWeights` 之和 `> 0` | `[机甲表] 机甲 "titan" 的 stats.dashDuration 必须大于 0` |
| 9 | 颜色与 CSS 主题完整 | `palette` 所有 Hex 字段为 `[0x000000, 0xffffff]` 合法整数；`ultImpactAccent` 为合法 24-bit HEX；`themeCss` 中 `#RRGGBB` 正则匹配且 `accentRgb` 满足 `^\d{1,3},\s*\d{1,3},\s*\d{1,3}$` | `[机甲表] 机甲 "titan" 的 themeCss.accentRgb 格式非法` |
| 10 | 默认对阵可用 | `MECHA_REGISTRY[DEFAULT_P1_MECHA_ID]` 与 `MECHA_REGISTRY[DEFAULT_P2_MECHA_ID]` 均存在 | `[注册表] 缺少默认对阵机甲 "valkyrie" 或 "ronin"` |

---

## 5. 执行器最小改造清单与零冲突并行拆包方案

### 5.1 逐文件最小改造清单

1. **契约与配置层（Phase 0，串行锁死接口）**
   - `src/types/game.ts`：引入 `MatchSlot`, `MatchupConfig`, `MechaPaletteColors`, `ImpactFrameOverride`, `custom_accent`；在渲染/HUD/结算/VFX/Audio/Camera 契约中补齐 `slot: MatchSlot` 字段。
   - `src/config/skills.ts`（新建）：导出 `SKILL_REGISTRY` 与辅助查询 `getSkillDef(id)`。
   - `src/config/mechas.ts`（新建）：导出 `MECHA_REGISTRY` 与 `getMechaDef(id)` / `resolveMechaSkills(def)`。
   - `src/config/validator.ts`（新建）：导出 `validateRegistries()` 与 `RegistryValidationError`。
   - `src/config/balance.ts`：保留全局规则 `MATCH_CONFIG / ARENA_CONFIG / COMBAT_RULES_CONFIG / COMBAT_FEEL_CONFIG / CAMERA_CONFIG`；`spawnPositions` 增加按 `MatchSlot` 索引兼容（或 `SPAWN_POSITIONS_BY_SLOT`），避免破坏既有仿真脚本导入。

2. **Track A — 战斗核心与 AI（独占 `src/core/BattleTypes.ts`, `BattleEngine.ts`, `MechaAI.ts`）**
   - `BattleTypes.ts`：`MechaRuntime` 新增 `readonly slot: MatchSlot; readonly def: MechaDef; readonly skillCooldowns: Record<string, number>;`。
   - `BattleEngine.ts`：
     - 构造支持 `new BattleEngine(art, directorCam, matchup = DEFAULT_MATCHUP)` + 新增 `setMatchup(matchup)` 方法（供选人 UI 切换）；
     - 全部按机甲分槽状态（`kungFu`, `phase2SteamTimers`, `rigs`, `vfx`, `audio`, `result.slotStats`）改用 `m.slot` 索引；
     - 删除 `V4_MECHA_META`，改读 `m.def`；
     - 新增统一通用技能执行入口 `executeSkill(m, opp, skill: SkillDef)`（统一驱动 `windupSec`、`hitAtSec`、`multiHitTimes`、`dashSpeed`、`airApex` 抛物线、`knockback`、`skidPower`、`hitstopKey`、`vfxPreset`、`sfxPreset`），`valkyrie / ronin` 的三连拳/飞踢/下砸/大招直接路由该执行器，数值 100% 等价。
   - `MechaAI.ts`：
     - `getUnitKungFu(slot: MatchSlot)` 改为按席位查询；
     - 删除 L254-256 `m.id === 'valkyrie'` 硬分支，改读 `m.def.aiProfile.defenseWeights`；
     - `thinkAI` 按距离与冷却从 `m.def.skillIds` 筛选可用 `SkillDef`，按 `skill.aiWeight * archetypeTendency` 加权抽签（在 `valkyrie / ronin` 下保持完全一致的选招概率与 RNG 消耗次数！）。

3. **Track B — 导演运镜（独占 `src/core/DirectorCamera.ts`）**
   - 修复 L813 (`winnerSlot`)、L1239/L1253/L1299 (`ultTelegraphSlot`)、L1405-1406 (`focusSlot`)、L1610（读 `event.impactAccentHex / impactAngleRad` 或 `MECHA_REGISTRY[hero.id]`，不再硬判 `'valkyrie'`）。
   - 保持全部 v4.3 4 段大招特写、距离自适应 `1.65°` 顿震护栏与防眩晕指标 100% 不变。

4. **Track C — 3D 美术、渲染管线、VFX 与音效（独占 `src/art/*`）**
   - `RenderPipeline.ts`：添加 `uImpactAccent`、`uImpactAngle`、`custom_accent` 分支与 `triggerImpactFrame(..., override?)` 重载。
   - `mechaPalette.ts`：`createMechaMaterialSet(palette, assembly.armorFinish, textures)` 不再查全局写死表与 `id === 'ronin'`。
   - `mechaFactory.ts`：`createMechaRig(def: MechaDef, textures)` 消费 `def.assembly`（头型/肩甲/拳套/比例/饰条槽位），同时对 `valkyrie` / `ronin` 产出的几何网格与材质参数保持像素级一致。
   - `vfxManager.ts`：`slashTrails / chargeVisuals / lastAfterimagePos` 键改 `MatchSlot`，移除全部 `unitId === 'valkyrie'` 硬判断。
   - `audioEngine.ts`：`telegraphHandles` 键改 `MatchSlot`。
   - `art/index.ts`：`rigs: Record<MatchSlot, IMechaRig>`，支持传入 `matchup` 与 `setMatchup(matchup)` 热重建双机 Rig。

5. **Track D — 赛博 UI 与应用装配（独占 `src/ui/HudOverlay.ts`, `src/ui/styles.css`, `src/main.ts`）**
   - `styles.css`：颜色变量统一 `--unit-*`（保留 `.p1`/`.p2` 静态默认色与布局镜像）。
   - `HudOverlay.ts`：移除 `V4_UNIT_DISPLAY` / `V43_ULT_META`；按 `snap.p1 / snap.p2` 的 `themeCss` 动态写 CSS 变量；结算面板读 `res.slotStats.p1 / p2`；大招角标读 `snap.ultCasterSlot` + `snap.ultMoveName`。
   - `main.ts`：启动首行调用 `validateRegistries()`，出错时在界面给出清晰中文错误提示。

### 5.2 四泳道零冲突并行拆包计划

```mermaid
flowchart TD
  P0["Phase 0 (契约锁定 · 串行)<br/>types/game.ts + config/{skills,mechas,validator,balance}.ts"]
  TA["Track A · Core/AI<br/>BattleTypes, BattleEngine, MechaAI"]
  TB["Track B · Camera<br/>DirectorCamera.ts"]
  TC["Track C · Art/Shader/Audio<br/>art/index, mechaPalette, mechaFactory,<br/>RenderPipeline, vfxManager, audioEngine"]
  TD["Track D · UI/Bootstrap<br/>HudOverlay.ts, styles.css, main.ts"]
  P2["Phase 2 · 集成回归与冒烟验收<br/>tsc --noEmit + npm run build + 零漂移回归 + 第5机冒烟"]

  P0 --> TA
  P0 --> TB
  P0 --> TC
  P0 --> TD
  TA --> P2
  TB --> P2
  TC --> P2
  TD --> P2
```

> **零冲突保证**：Phase 0 合并后，Track A / B / C / D 四个泳道修改的文件集合**严格两两不相交**，可由 4 名成员同步并行推进并通过 `npx tsc --noEmit` 独立自验。

---

## 6. 零漂移回归验证 & 第 5 台测试机甲纯配置冒烟方案

### 6.1 `valkyrie vs ronin` 逐字段零漂移验证（Zero-Drift Gate）
1. **改造前基线冻结**：使用现有无头 60Hz 仿真脚本，对固定 20 个种子（`seed = 1..20`）运行 `valkyrie vs ronin`，导出 `baseline_v43_20seeds.json`（记录每局 `winner`, `reason`, `duration`, `p1/p2 finalHp`, `finalShield`, `damageDealt`, `armorBreaksInflicted`, `perfectParries`, `ultsUsed`, `coreShattered`）。
2. **改造后逐字段比对**：
   - 在注册表中保证 `valkyrie` / `ronin` 的技能数值、冷却、AI 权重与 RNG 消费顺序完全一致；
   - 运行同一批 `seed = 1..20` 对比基线：
     - **强一致性断言**：单局胜负、`ultsUsed`、`perfectParries`、`armorBreaksInflicted`、`coreShattered` 偏差 `=== 0`，`duration` 偏差 `<= 0.05s`，`finalHp` 偏差 `<= 1`（或开启严格 RNG 锁序达成 **100% 比特级一致**）；
   - **40 场统计分布门禁**：胜率稳落 `45% ~ 55%`、均时长 `68 ~ 82s`、超时率 `<= 8%`、`DirectorCamera` 16 场 60Hz 遥测全指标保持 v4.3 全绿。

### 6.2 对调战 & 镜像战专项冒烟（Slot-Decoupling Gate）
在无头脚本中各跑 5 场并校验 0 异常、双槽位完全独立：
- **对调战** `ronin (p1) vs valkyrie (p2)`：验证 `p1` 镜头焦点、HUD 颜色 (`#ff981a`)、大招裂屏冲击帧 (`gold_black`) 全部正确跟随 `p1 = ronin`，不与 `valkyrie` 错位。
- **镜像战** `valkyrie (p1) vs valkyrie (p2)` 与 `ronin (p1) vs ronin (p2)`：验证 `art.rigs.p1 !== art.rigs.p2`、双方 `kungFu` / `slashTrails` / `chargeVisuals` / `telegraphHandles` / `result.slotStats.p1` vs `p2` 独立更新零串台。

### 6.3 第 5 台测试机甲“纯改配置、零改引擎”冒烟测试（Config-Only Extensibility Gate）
在 Phase 2 验收中执行一次端到端可扩展性演练（完成后可保留为测试夹具或合入可选角色）：
1. **仅修改 2 个配置文件**：
   - `src/config/skills.ts`：新增 1 条多段重击技能（如 `smoke_bot_twin_slam`，配置 `multiHitTimes: [0.34, 0.58]`、`airApex: 2.8`、`skidPower: 1.2`）与 1 条必杀（`smoke_bot_ult_jade`）；
   - `src/config/mechas.ts`：新增 `MECHA_REGISTRY['smoke_bot_5']`（设定翡翠青 `#10f5c0` 配色、`ultImpactAccent: 0x10f5c0`、`ultImpactAngle: 0.42`、`headStyle: 'heavy_helm'`、`gauntletStyle: 'pile_bunker'`）。
2. **硬门禁断言**：
   - `git diff --name-only src/core src/art src/ui` 必须输出 **空（0 行引擎/渲染/Shader/UI 改动）**；
   - `validateRegistries()` 通过（且故意破坏 1 条非法 `skillId` / 负 `duration` 时能准确抛出中文错误）；
   - `npx tsc --noEmit` 与 `npm run build` 零错误通过；
   - 无头对局运行 `smoke_bot_5 vs valkyrie`、`smoke_bot_5 vs smoke_bot_5` 各 5 场均在 `55~90s` 内正常 KO 结算，且冲击帧正确下发 `custom_accent (0x10f5c0, 0.42)`、HUD 正确注入 `--unit-accent: #10f5c0`！
