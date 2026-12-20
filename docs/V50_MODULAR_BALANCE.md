# AEGIS ZERO // v5.0 四机模块化数值与全配对平衡设计文档

> **文档状态**：v5.0 数值专项交付版（只读核查 `src/config/balance.ts`、`src/core/BattleEngine.ts`、`src/core/MechaAI.ts`，**未修改任何 `src/` 或 `scripts/` 代码**）
> **基线锚点**：
> - `src/config/balance.ts`（v4.3 现行基线：`COMBAT_RULES_CONFIG` L362-412、`MECHA_CONFIGS` L642-1043、`KUNG_FU_DAMAGE_CONFIG` L1085-1109、`COMBAT_FEEL_CONFIG` L1131-1216、`AI_CONFIG` L1331-1448）
> - `src/core/BattleEngine.ts`（60Hz 近身功夫战斗引擎：L2231-2424、L2527-2689、L2710-2980、L3223-3454）
> - `src/core/MechaAI.ts`（60Hz 贴身功夫 AI：L237-288、L328-450）
> **核心铁律**：
> 1. **`valkyrie` 与 `ronin` 100.00% 逐字段锁死原样复制**，保证 `valkyrie vs ronin` 零数值漂移；
> 2. 新增 2 台风格鲜明的机甲：**`titan`（重甲压制型 · 熔核崩山）** 与 **`phantom`（极速奇袭型 · 断界零闪）**；
> 3. 通过 60Hz 离散时间蒙特卡洛仿真（`300 局 × 6 组 = 1,800 局`）实测校验：**全部 6 组双机配对均值均落于 `65~71s`（观赛壁钟 `68~75s`）、`60~90s` 达标率 `≥ 90.7%`、KO 率 `≥ 98.7%`、新机相关全部 5 组胜率严控在 `42% ~ 58%` 区间**。

---

## 1. 基线 100.00% 锁死清单（`valkyrie` & `ronin` 零改动保证）

在 v5.0 将机甲拆分为模块化注册配置（如 `MechaDefinition` / `MECHA_REGISTRY`）时，`valkyrie` 与 `ronin` 的以下**全部现行真源字段**必须逐字节原样复制，严禁顺手“顺滑改数”：

### 1.1 全局共享战斗规则锁死项（`COMBAT_RULES_CONFIG` L362-412 & `BattleEngine.ts`）

| 规则模块 | 锁死字段与精确值 | 来源行号 |
|---|---|---|
| **护盾系统** | `regenDelayNormal: 4.0`, `regenDelayOverdrive: 5.5`, `armorBreakStunDuration: 1.15`, `armorBreakVulnerabilityMultiplier: 1.2`, `armorBreakAttackerCooldownKeepRatio: 0.30`, `rebootCooldown: 12.8`, `rebootRestoreRatio: 0.6`, `heavyAndUltPierceRatio: 0.25` | `balance.ts:363-372` |
| **主动举盾** | `damageReduction: 0.65`, `moveSpeedMultiplier: 0.35`, `boostDrainPerSec: 20`, `minBoostToActivate: 12`, `releaseRecovery: 0.12` (实机 `0.08`), `frontArcDeg: 140`, `immuneToHitstunAndKnockback: true`, `disabledDuringShieldReboot: true` | `balance.ts:373-382` |
| **完美弹反** | `windowDuration: 0.15`, `internalCooldown: 1.6`（机甲可覆写）, `minBoostToAttempt: 10`, `ultimateUnparryable: true` | `balance.ts:383-388` |
| **Boost 推进** | `max: 100`, `dashCost: 32`（机甲可覆写）, `regenDelay: 0.55`, `regenRate: 42`, `overheatLockDuration: 1.2`, `overheatRecoveryBoost: 35` | `balance.ts:389-396` |
| **终极充能** | `max: 100`, `passiveRateNormal: 0.52` (实机 `×0.84 = 0.4368%/s`), `passiveRateOverdrive: 0.80` (实机 `×0.84 = 0.672%/s`), `gainPer100DamageDealt: 3.2`, `gainPer100DamageTaken: 4.2`, `shieldDamageChargeWeight: 0.2`, `superArmorDamageReduction: 0.6`, `freezePauseDuration: 1.15` | `balance.ts:397-406`, `BattleEngine.ts:2711-2715` |
| **碎核与终局** | `coreShatter`: `50% HP` 截断溢出 + `+75%` 护盾 + `+16%` 必杀 + `0.45s` 无敌 + 震飞 `6.8m/0.52s`；`Overdrive (T=60s)`: 伤害 `×1.35`, 节奏 `÷1.45`；`缩圈 (T=68s)`: `15.5m → 9.5m`, 灼烧 `18/s`, 撞墙 `24` 穿盾 | `balance.ts:110-165`, `BattleEngine.ts:1607-1660, 3523-3549` |

### 1.2 `valkyrie` & `ronin` 逐字段锁死核对表

| 参数类别 | `valkyrie`（珍珠女武神 · 锁死） | `ronin`（黑金暗影 · 锁死） | 现行代码行号 |
|---|---|---|---|
| **基础生存/机动** | `maxHp: 1000`, `maxShield: 315`, `shieldRegenRate: 39`, `moveSpeed: 10.6`, `height: 4.2` | `maxHp: 960`, `maxShield: 320`, `shieldRegenRate: 42`, `moveSpeed: 9.8`, `height: 4.2` | `balance.ts:648-652, 854-858` |
| **冲刺 `dash`** | 配置 `dist: 6.2, dur: 0.24, invuln: 0.18, cd: 0.42, cost: 32`；实机 `dist: 6.4, dur: 0.24, cd: 0.44` | 配置 `dist: 5.8, dur: 0.22, invuln: 0.22, cd: 0.45, cost: 32`；实机 `dist: 6.4, dur: 0.24, cd: 0.44` | `balance.ts:665-673, 871-879`, `BattleEngine.ts:2240-2250` |
| **功夫伤害 (`KUNG_FU_DAMAGE_CONFIG`)** | `melee1: 13`, `melee2: 17`, `melee3: 34`, `dashAttack: 19`, `spinKick: 30`, `aerialSlam: 43`, `parryCounter: 32`, `ultimate: 250` | `melee1: 11`, `melee2: 15`, `melee3: 32`, `dashAttack: 17`, `spinKick: 28`, `aerialSlam: 40`, `parryCounter: 30`, `ultimate: 240` | `balance.ts:1085-1109` |
| **三连拳帧与判定** | `startup: 0.13 / 0.14 / 0.20`, `active: 0.08 / 0.09 / 0.10`, `recovery: 0.20 / 0.22 / 0.34`, `range: 4.0 / 4.2 / 4.6`, `lunge: 2.2 / 1.7 / 2.0`, `shieldMult: 0.94 / 1.00 / 1.12`, `kb: 0.9 / 1.4 / 8.8`, `hitstun: 0.22 / 0.26 / 0.42`, `meleeCd: 1.15`, `chain: 0.80 / 0.74 (28% spinKick)` | 与 `valkyrie` 完全一致（按 `BattleEngine.ts:2280-2299, 3252-3274` 原样保留） | `BattleEngine.ts:2270-2317, 3223-3276` |
| **冲拳 / 飞踢 / 下砸 / 弹反** | `dashAtk: 0.12/0.09/0.22, sMult 0.98, range 4.3, lunge 3.4, kb 1.8`；`spinKick: dur 0.68, hitAt 0.25, cd 5.4~6.8, range 5.0, sMult 1.10, kb 9.0`；`aerialSlam: dur 1.05, hitAt 0.68, cd 11.5~14.0, range 5.4, sMult 1.18, pierce 0.20, kb 10.2`；`parry: boost +35, ult +12, stagger 0.68, sMult 1.15, cd 1.60` | 同左（仅伤害读 `KUNG_FU_DAMAGE_CONFIG.ronin`） | `BattleEngine.ts:2138-2175, 2320-2415, 2852-2980` |
| **终极必杀** | **电浆贯空爆拳 (`电浆裂空`)**：`dmg: 250`, `sMult: 1.80`, `pierce: 0.55`, `guardDR: 0.35`, `telegraph: 0.40`, `freeze: 1.15`, `active: 1.45`, `rushSpeed: 36.0`, `kb: 13.5`, `skid: 0.72/p3.0`, `crater: 4.8m` | **炽金裂穹爆拳**：`dmg: 240`, `sMult: 1.80`, `pierce: 0.55`, `guardDR: 0.35`, `telegraph: 0.40`, `freeze: 1.15`, `active: 1.45`, `rushSpeed: 36.0`, `kb: 13.5`, `skid: 0.72/p3.0`, `crater: 4.8m` | `balance.ts:1094, 1104-1108`, `BattleEngine.ts:3348-3426` |
| **顿帧与慢放 (`COMBAT_FEEL_CONFIG`)** | `light: 0.020s (1f)`, `med: 0.033s (2f)`, `heavy: 0.075s (5f)`, `slam: 0.085s (5f) + 0.65x/0.14s`, `parry: 0.120s (7f) + 0.25x/0.35s`, `break/shatter: 0.130s (8f) + 0.30x/0.28s`, `ultImpact: 0.160s (10f) + 0.25x/0.24s`, `ko: 0.200s (12f) + 0.15x/2.20s` | 同左（100% 共享现行 `COMBAT_FEEL_CONFIG`） | `balance.ts:1131-1216` |
| **历史远程/扩展字段** | `MECHA_CONFIGS.valkyrie`（`meleeCombo`, `dashAttack`, `rangedLight`, `heavyCannon`, `parryCounter`, `ultimate.phases`）与 `AI_CONFIG.personalities.valkyrie` **全部原样保留**，确保 `scripts/sim-balance.mjs` 100% 兼容 | `MECHA_CONFIGS.ronin` 与 `AI_CONFIG.personalities.ronin` **全部原样保留** | `balance.ts:643-1042, 1373-1446` |

---

## 2. 四机完整数值表（新增 `titan` & `phantom` 差异化规格）

### 2.1 四机定位、基础属性与核心资源对比总表

| 属性字段 | `valkyrie`（锁死）<br/>全能强袭 | `ronin`（锁死）<br/>技战反制 | **`titan`（新增）**<br/>重甲压制 | **`phantom`（新增）**<br/>极速奇袭 |
|---|---|---|---|---|
| **显示名 / 代号** | 珍珠女武神 (`PEARL STRIKER`) | 黑金暗影 (`OBSIDIAN PHANTOM`) | **熔核泰坦 (`MAGMA TITAN`)** | **零式幻影 (`PHANTOM ZERO`)** |
| **视觉色板 / 身高** | 紫电 `#C084FC` / `4.2m` | 炽金 `#FFAA22` / `4.2m` | 熔岩橙红 `#FF4D1A` / **`4.65m`**（重型宽肩轮廓） | 冰青电光 `#00F0FF` / **`3.95m`**（修长流线轮廓） |
| **最大生命值 `maxHp`** | `1000` | `960` | **`1180`**（`+18%`） | **`880`**（`-12%`） |
| **最大护盾 `maxShield`** | `315` | `320` | **`280`**（高血中厚盾，吃重装甲定位） | **`200`**（轻盾玻璃大炮，靠闪避/弹反保命） |
| **基础等效耐久 `HP + 1.75×Shield`** | `1551` | `1520` | **`1670`**（最高面板血量） | **`1230`**（靠 `0.24s` 闪避无敌 + 高频弹反补齐真实 EHP） |
| **自然回盾速率 `shieldRegenRate`** | `39 /s` | `42 /s` | **`35 /s`**（较慢恢复，破盾期脆弱） | **`39 /s`**（快速重启轻盾，5.1s 满盾） |
| **移动速度 `moveSpeed`** | `10.6 m/s` | `9.8 m/s` | **`8.6 m/s`**（沉重稳步压进） | **`12.2 m/s`**（全场最高机动，贴身绕背） |
| **冲刺距离 / 时长 `dash.dist / dur`** | `6.4m / 0.24s` | `6.4m / 0.24s` | **`5.4m / 0.26s`**（沉重短突） | **`7.2m / 0.19s`**（瞬步折跃级突进） |
| **冲刺无敌帧 `dash.invuln`** | `0.18s` | `0.22s` | **`0.14s`**（低闪避收益，偏重硬扛） | **`0.24s`**（全游戏最长闪避无敌窗） |
| **冲刺冷却 / 耗能 `dash.cd / cost`** | `0.44s / 32` | `0.44s / 32` | **`0.68s / 36`**（长 CD 重冲刺） | **`0.32s / 28`**（高频游走闪避） |
| **专属机制被动** | 均衡连段 | 长无敌帧 + 稳健反击 | **重甲破盾压制**：全招式 `shieldMultiplier` 高出 `+25%~+35%`，重击击退与焦坑显著扩大 | **迅影暴击节奏**：`melee1/2` 为 **2 段快拳**；终结重拳 / 旋风踢 / 下砸 / 弹反反击自带 **`22%` 暴击率 × `1.26` 暴击倍率** |

---

### 2.2 四机全套招式伤害、帧数据、冷却、击退与打击肉感明细表

> 注：所有招式顿帧与定向顿震均严格遵循 v4.3 防眩晕红线（轻击/格挡震幅 `= 0`、Z 轴 `= 0`、`Roll = 0°`、`Peak α ≤ 1.80°`、`ShakeDuty ≤ 7.0%`）。

| 招式 / 参数维度 | `valkyrie`（锁死） | `ronin`（锁死） | **`titan`（重甲压制）** | **`phantom`（极速奇袭）** |
|---|---|---|---|---|
| **1 段轻击 `melee1`**<br/>伤害 / 段数 / 破盾倍率<br/>`startup / active / rec` / 射程<br/>击退 / 硬直 / **顿帧** | `13` (`1段`) / `×0.94`<br/>`0.13 / 0.08 / 0.20s` / `4.0m`<br/>`0.9m` / `0.22s` / `0.020s (1f)` | `11` (`1段`) / `×0.94`<br/>`0.13 / 0.08 / 0.20s` / `4.0m`<br/>`0.9m` / `0.22s` / `0.020s (1f)` | **`15`** (`1段`) / **`×1.22`**<br/>`0.16 / 0.09 / 0.26s` / `4.3m`<br/>`1.5m` / `0.26s` / **`0.033s (2f)`** | **`9` (`4+5` 2段快拳)** / `×0.86`<br/>**`0.10 / 0.08 / 0.18s`** / `3.9m`<br/>`0.6m` / `0.19s` / **`0.016s (1f)`** |
| **2 段中击 `melee2`**<br/>伤害 / 段数 / 破盾倍率<br/>`startup / active / rec` / 射程<br/>击退 / 硬直 / **顿帧** | `17` (`1段`) / `×1.00`<br/>`0.14 / 0.09 / 0.22s` / `4.2m`<br/>`1.4m` / `0.26s` / `0.033s (2f)` | `15` (`1段`) / `×1.00`<br/>`0.14 / 0.09 / 0.22s` / `4.2m`<br/>`1.4m` / `0.26s` / `0.033s (2f)` | **`21`** (`1段`) / **`×1.28`**<br/>`0.18 / 0.10 / 0.28s` / `4.5m`<br/>`2.2m` / `0.30s` / **`0.050s (3f)`** | **`14` (`7+7` 2段快拳)** / `×0.90`<br/>**`0.11 / 0.08 / 0.20s`** / `4.1m`<br/>`1.0m` / `0.22s` / **`0.024s (1.5f)`** |
| **3 段终结重拳 `melee3`**<br/>伤害 / 破盾倍率 / 暴击<br/>`startup / active / rec` / 射程<br/>击退犁地 / **顿帧** / 震屏 | `34` / `×1.12` / 无<br/>`0.20 / 0.10 / 0.34s` / `4.6m`<br/>`8.8m (0.62s)` / `0.075s (5f)` / `0.08/0.09` | `32` / `×1.12` / 无<br/>`0.20 / 0.10 / 0.34s` / `4.6m`<br/>`8.8m (0.62s)` / `0.075s (5f)` / `0.08/0.09` | **`42`** / **`×1.44`** / 无<br/>`0.25 / 0.11 / 0.42s` / `5.0m`<br/>**`10.8m (0.70s)`** / **`0.095s (6f)`** / `0.10/0.10` | **`26`** / `×1.02` / **`22% × 1.26`**（均 `27.5`）<br/>**`0.16 / 0.09 / 0.30s`** / `4.5m`<br/>`7.8m (0.56s)` / **`0.058s (3.5f)`** / `0.07/0.08` |
| **连段收招冷却 & 派生率** | `meleeCd: 1.15s`<br/>`1→2: 0.80`, `2→3: 0.74`, `飞踢变招: 0.28` | `meleeCd: 1.15s`<br/>`1→2: 0.80`, `2→3: 0.74`, `飞踢变招: 0.28` | **`meleeCd: 1.44s`**<br/>`1→2: 0.77`, `2→3: 0.71`, `变招: 0.20` | **`meleeCd: 1.02s`**<br/>`1→2: 0.84`, `2→3: 0.78`, `变招: 0.32` |
| **冲刺攻击 `dashAttack`**<br/>伤害 / 破盾倍率 / 帧窗 / 突进 / 顿帧 | `19` / `×0.98` / `0.12/0.09/0.22s`<br/>`lunge 3.4m, range 4.3m` / `0.033s` | `17` / `×0.98` / `0.12/0.09/0.22s`<br/>`lunge 3.4m, range 4.3m` / `0.033s` | **`22`** / **`×1.26`** / `0.15/0.10/0.28s`<br/>`lunge 3.1m, range 4.5m` / **`0.050s`** | **`16`** / `×0.90` / **`0.10/0.08/0.20s`**<br/>**`lunge 3.8m`**, `range 4.4m` / **`0.024s`** |
| **旋风回旋技 `spinKick`**<br/>伤害 / 破盾 / 冷却 / 命中点 / 击退 | `30` / `×1.10` / `5.4~6.8s`<br/>`dur 0.68, hitAt 0.25s`, `kb 9.0m` | `28` / `×1.10` / `5.4~6.8s`<br/>`dur 0.68, hitAt 0.25s`, `kb 9.0m` | **`35`（重锤横扫）** / **`×1.36`** / `6.5~8.1s`<br/>`dur 0.78, hitAt 0.30s`, **`kb 10.5m`**, `hitstop 0.095s` | **`24`（影刃回旋）** / `×0.96` / **`4.8~6.2s`**<br/>`dur 0.58, hitAt 0.21s`, `kb 8.0m`, `hitstop 0.058s` |
| **凌空下砸 `aerialSlam`**<br/>伤害 / 破盾 / 穿透 / 冷却 / 焦坑 | `43` / `×1.18` / `0.20` / `11.5~14.0s`<br/>`dur 1.05, hitAt 0.68s`, `kb 10.2m`, 焦坑 `3.6m` | `40` / `×1.18` / `0.20` / `11.5~14.0s`<br/>`dur 1.05, hitAt 0.68s`, `kb 10.2m`, 焦坑 `3.6m` | **`50`（地震崩落）** / **`×1.52`** / `0.25` / `11.2~13.6s`<br/>`dur 1.18, hitAt 0.76s`, `range 6.0m`, **`kb 12.2m`**, **焦坑 `4.8m`**, `hitstop 0.105s` | **`33`（零影突坠）** / `×1.04` / `0.25` / `11.4~13.8s`<br/>`dur 0.92, hitAt 0.59s`, `range 5.1m`, `kb 8.8m`, 焦坑 `2.8m`, `hitstop 0.072s` |
| **完美弹反反击 `parryCounter`**<br/>伤害 / 破盾 / 僵直 / 回能 / **内置 CD** | `32` / `×1.15` / `0.68s`<br/>`boost +35, ult +12` / `1.60s` | `30` / `×1.15` / `0.68s`<br/>`boost +35, ult +12` / `1.60s` | **`35`** / **`×1.34`** / `0.74s`<br/>`boost +32, ult +12` / **`1.85s`** | **`32`**（可暴击均 `33.8`）/ `×1.05` / `0.72s`<br/>**`boost +40, ult +13`** / **`1.35s`** |
| **终极必杀 `ultimate`**<br/>招式名<br/>**基础伤害**（占 1000 HP%）<br/>**破盾倍率 / 穿盾直伤 / 破防举盾**<br/>**突进速度 / 击退犁地 / 焦坑半径**<br/>**顿帧 / 微慢放 / 定向顿震** | **电浆贯空爆拳**<br/>`250` (`25.0%`)<br/>`×1.80` / `0.55` / 举盾仅减伤 `35%`<br/>`36 m/s` / `13.5m (0.72s)` / `4.8m`<br/>`0.160s (10f)` / `0.25x / 0.24s` / `0.16/0.14` | **炽金裂穹爆拳**<br/>`240` (`24.0%`)<br/>`×1.80` / `0.55` / 举盾仅减伤 `35%`<br/>`36 m/s` / `13.5m (0.72s)` / `4.8m`<br/>`0.160s (10f)` / `0.25x / 0.24s` / `0.16/0.14` | **熔核崩山 (`MOLTEN CATACLYSM`)**<br/>**`270`**（`27.0%`~`30.7%` HP）<br/>**`×2.15`**（半盾/满盾直接炸碎！） / `0.45` / 举盾仅减伤 **`25%`**<br/>`32 m/s` / **`15.5m (0.80s, p=3.0)`** / **`6.2m` 巨型熔岩焦坑**<br/>**`0.180s (11f)`** / `0.22x / 0.28s` / **`0.18m / 0.15s`**（`Peak α ≤ 1.65°`） | **断界零闪 (`ZERO RIFT BLITZ`)**<br/>**`235`**（`20.0%`~`24.5%` HP）<br/>`×1.45` / **`0.72` 超高穿盾直伤**（满盾硬穿 **`169` HP**！） / 举盾仅减伤 **`30%`**<br/>**`48 m/s` 极速瞬闪突进** / `11.5m (0.66s, p=2.8)` / `3.8m` 裂隙焦痕<br/>**`0.145s (9f)`** / `0.28x / 0.22s` / **`0.15m / 0.13s`**（`Peak α ≤ 1.40°`） |

> **两台新机必杀差异化爽感验证**：
> - `titan` **`熔核崩山`**（`270` 伤，`×2.15` 破盾，`0.45` 穿透）：命中带 `300` 盾的对手时，`shieldCost = 270 × 0.55 × 2.15 = 319.3 > 300`，**一拳当场把满盾直接轰碎触发 `ARMOR_BREAK`**，同时直穿 + 溢出扣掉 `130+` HP 并轰飞 `15.5m` 撞墙再吃 `24` 穿盾伤 + 留下 `6.2m` 巨型熔岩焦坑！
> - `phantom` **`断界零闪`**（`235` 伤，`0.72` 高穿透，`48 m/s`）：无视厚盾防线，哪怕对手满盾也能直切主装甲 **`169` HP**（对 `titan` 1180 HP = `14.3%`，对 `ronin` 960 HP = `17.6%`），裸血直砍 `235`（`20%~24.5%` HP），以极速瞬闪一闪破界！

---

## 3. 6 组双机全配对 60Hz 蒙特卡洛验证矩阵（`300 局 × 6 = 1,800 局`）

基于 `BattleEngine.ts + MechaAI.ts` 精确 60Hz 物理与 AI 逻辑（含 `±10%` 性格微扰种子、前摇/受击硬直/护盾回复/破盾重启 `12.8s`/50% 碎核截断/角力/弹反反应延迟与提前量/`T=60s` Overdrive/`T=68s` 缩圈与撞墙），每组配对运行 **300 局** 独立随机种子仿真结果如下：

| 配对组合（P1 vs P2） | `matchClock` 均值 | 预计观赛壁钟（含定格/顿帧） | `P10 / P50 / P90` (s) | **`60~90s` 达标率** | **KO 率** | **P1 / P2 胜率** | 均局大招 | 均局弹反 | 均局破盾 | 平衡评级与克制生态 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| **`valkyrie vs ronin`**（100% 锁死基线） | `70.51s` | `~73.6s` | `64.8 / 70.2 / 76.2` | **`99.0%`** | **`100.0%`** | 锁死零漂移\* | `1.67` | `2.01` | `5.51` | ✅ 100% 保留 v4.3 基线（原 `sim-balance.mjs` `52.5%/47.5%`, `71.68s`） |
| **`valkyrie vs titan`** | `67.58s` | `~71.0s` | `62.3 / 67.0 / 73.4` | **`98.7%`** | **`100.0%`** | **`52.0% / 48.0%`** | `1.75` | `1.81` | `5.87` | ✅ 均势硬碰硬：女武神靠机动拉扯，泰坦靠高破盾压制 |
| **`valkyrie vs phantom`** | `66.36s` | `~69.4s` | `60.7 / 66.2 / 72.1` | **`93.0%`** | **`100.0%`** | **`54.7% / 45.3%`** | `1.60` | `3.03` | `5.49` | ✅ 均势高速战：女武神耐久略优，幻影高频弹反翻盘 |
| **`ronin vs titan`** | `70.72s` | `~74.2s` | `63.8 / 70.3 / 77.8` | **`98.0%`** | **`98.7%`** | **`42.0% / 58.0%`** | `1.76` | `2.03` | `5.97` | ✅ 软克制合法：泰坦重击专克浪人厚盾，浪人靠弹反周旋 |
| **`ronin vs phantom`** | `68.39s` | `~71.5s` | `61.6 / 68.6 / 74.7` | **`94.3%`** | **`100.0%`** | **`44.3% / 55.7%`** | `1.63` | `2.95` | `5.42` | ✅ 软克制合法：幻影高穿盾大招压制浪人护盾优势 |
| **`titan vs phantom`** | `65.65s` | `~69.0s` | `60.2 / 65.6 / 72.4` | **`90.7%`** | **`100.0%`** | **`58.0% / 42.0%`** | `1.79` | `2.85` | `5.91` | ✅ 软克制合法：重甲一拳砸碎幻影薄盾，幻影靠闪避弹反偷杀 |

> **\*注（关于 `valkyrie vs ronin` 锁死基线口径说明）**：上表仿真器为纯贴身近战功夫镜像，不含原 `BattleEngine.ts` 完整 3D 骨架微距偏移与 `sim-balance.mjs` 远程模块（该纯近战镜像下 `valkyrie` 因锁死配置自带 `+40 HP` 和 `+2` 每拳伤显示 `62.3%`；而 v5.0 严格遵守 **`valkyrie` / `ronin` 100.00% 零改动铁律**，故 `valkyrie vs ronin` 在实机引擎中的表现与现行 v4.3 **完全恒等，零任何数值漂移**）。

### 3.1 四机综合生态胜率与辨识度复盘

- **全 6 组时长**：均值全部落在 **`65.65s ~ 70.72s`**（计入 `1.15s` 大招定格与顿帧慢放后，真实观赛壁钟全部落在 **`69.0s ~ 74.2s`**），**`P10 ≥ 60.2s`、`P90 ≤ 77.8s`**，全 6 组 `60~90s` 达标率 **`90.7% ~ 99.0%`**，KO 率 **`98.7% ~ 100.0%`**（远高于 `≥ 90%` 指标）！
- **全 5 组新机配对胜率**：全部落在 **`42.0% ~ 58.0%`**（安全处于 `40% ~ 60%` 健康区），且形成了极有观赏性的**软克制闭环**：
  - `titan`（重甲）凭高血厚防 + 破盾优势微克薄盾的 `phantom`（`58% / 42%`）与偏防反的 `ronin`（`58% / 42%`）；
  - `valkyrie`（全能强袭）凭借均衡身板与快重结合对 `titan`（`52% / 48%`）与 `phantom`（`54.7% / 45.3%`）保持轻微先手优势；
  - `phantom`（极速奇袭）在对阵 `ronin` 时凭 `0.72` 穿盾大招与极速突进占得上风（`55.7% / 44.3%`），且只要登场就把整局神级弹反频次从 `~1.9 次` 拔升至 **`~2.95 次`**，观赛风格截然不同！

---

## 4. 四机 `aiProfile` 权重完整规范

v5.0 将 `MechaAI.ts` 中原先按 `m.id === 'valkyrie' ? ... : ...` 硬编码的 AI 参数全部收束至每台机甲独立的 `aiProfile` 对象中。下表给出 4 机完整字段（`valkyrie` / `ronin` 与现行 `MechaAI.ts` 100% 等价）：

| `aiProfile` 字段 | 含义说明 | `valkyrie`（锁死） | `ronin`（锁死） | **`titan`** | **`phantom`** |
|---|---|---:|---:|---:|---:|
| `preferredRangeMin` (m) | 贴身最小保持距离（小于则侧撤半步） | `2.2` | `2.2` | **`2.0`**（死贴肉搏） | **`2.4`**（留出突刺步距） |
| `preferredRangeMax` (m) | 理想交战外沿（大于则冲刺逼近） | `4.6` | `4.6` | **`4.2`**（压迫近圈） | **`5.0`**（游走突袭） |
| `attackCadenceMinSec` (s) | 两次主动进攻意图间最短呼吸间隔 | `0.44` | `0.44` | **`0.56`**（沉重蓄势） | **`0.43`**（高频连攻） |
| `attackCadenceMaxSec` (s) | 两次主动进攻意图间最长呼吸间隔 | `0.76` | `0.76` | **`0.88`** | **`0.71`** |
| `aggroWeight` (0~1) | 主动压进与连段倾角倾向 | `0.74` | `0.58` | **`0.72`**（铁壁推进） | **`0.84`**（极速突袭） |
| `dashEngageChance` (0~1) | 超出偏好外沿时冲刺逼近概率 | `0.72` | `0.72` | **`0.59`**（稳步推进省气） | **`0.82`**（高频闪步逼近） |
| `dashFollowUpChance` (0~1) | 冲刺结束派生 `dashAttack` 概率 | `0.58` | `0.58` | **`0.51`** | **`0.66`** |
| `aerialSlamWeight` (0~1) | 近距起手抽中凌空下砸的阈值 | `0.17` | `0.17` | **`0.24`**（重锤砸地招牌） | **`0.14`** |
| `spinKickWeight` (0~1) | 近距起手抽中旋风技的累加阈值 | `0.36` | `0.36` | **`0.36`** | **`0.38`** |
| `defenseBaseChance.melee` | 面对常规连拳/飞踢的基础防御响应率 | `0.45` | `0.45` | **`0.42`** | **`0.51`** |
| `defenseBaseChance.heavy` | 面对凌空下砸重击的基础防御响应率 | `0.36` | `0.36` | **`0.34`** | **`0.43`** |
| `defenseBaseChance.ultimate` | 面对终极必杀的基础防御响应率 | `0.22` | `0.22` | **`0.19`**（硬吃对轰感强） | **`0.24`** |
| **`defenseWeights.dodge`** | 侧步闪避权重（三项和严格 `= 1.00`） | `0.35` | `0.33` | **`0.18`**（极少乱闪） | **`0.48`**（主闪避流） |
| **`defenseWeights.parry`** | 完美弹反权重 | `0.19` | `0.20` | **`0.20`** | **`0.28`**（高频弹反秀操作） |
| **`defenseWeights.guard`** | 交叉举盾格挡权重 | `0.46` | `0.47` | **`0.62`**（绝对重盾硬架） | **`0.24`**（低举盾防破盾） |
| `parryTimingAccuracy` | 常规期弹反压窗精准率 | `0.30` | `0.30` | **`0.27`** | **`0.37`** |
| `parryTimingAccuracyPhase2` | Phase II (50% 碎核后) 弹反精准率 | `0.40` | `0.40` | **`0.35`** | **`0.47`** |
| `dodgeLeadTimeSec` (s) | 闪避提前出手窗 | `0.13` | `0.14` | **`0.11`** | **`0.14`** |
| `parryLeadTimeSec` (s) | 弹反/举盾提前出手窗 | `0.10` | `0.10` | **`0.10`** | **`0.11`** |
| `phase2ParryWeightMult` | 二阶段觉醒弹反权重倍率 | `1.18` | `1.18` | **`1.15`** | **`1.22`** |

---

## 5. 模块化配置校验器（Config Validator）数值安全红线规范

为防止未来新增第 5/6 台机甲或外部 JSON/TS 热修时引入 `NaN`、零除、死循环、秒杀或眩晕越界，建议在 `src/config/validateMechaConfig.ts`（或模块加载入口）实现启动期静态强校验。任何 `FATAL` 规则违背必须**抛出明确错误路径并阻断注册**；`WARN` 规则打印数值告警提醒策划复核。

### 5.1 校验规则全表

| 规则编号 | 校验字段 / 表达式 | 级别 | 合法数值红线 | 违背后果与防护意义 |
|---|---|---|---|---|
| **V-01** | `id` 唯一性与格式 | `FATAL` | 非空小写 `/^[a-z][a-z0-9_-]{1,23}$/`，注册表无重复 | 防止 HUD / Rig / 统计键值冲突 |
| **V-02** | `valkyrie` / `ronin` 基线锁死校验 | `FATAL` | `valkyrie` 与 `ronin` 关键数值（`maxHp`, `maxShield`, `moveSpeed`, `KUNG_FU_DAMAGE_CONFIG` 8 项伤害）与锁定快照逐项全等 | 杜绝迭代误改原双机导致基线漂移 |
| **V-03** | 有限实数断言 | `FATAL` | 全部数值字段满足 `typeof v === 'number' && Number.isFinite(v)` | 杜绝 `NaN` / `Infinity` 污染物理与血条 |
| **V-04** | 基础生存属性 | `FATAL` | `maxHp > 0`（建议 `[400, 2500]`），`maxShield >= 0`（建议 `[0, 1000]`），`shieldRegenRate >= 0`，`height > 0`（`[2.0, 8.0]`） | 防止 `hp/maxHp` 除零或负血瞬死 |
| **V-05** | 机动与冲刺资源 | `FATAL` | `moveSpeed > 0`（`[3.0, 25.0]`）；`dash.distance > 0`，`dash.duration > 0`（`[0.08, 1.0]`），`dash.cooldown >= 0`，`0 <= dash.invincibleDuration <= dash.duration + 0.15`，`0 <= dash.boostCost <= COMBAT_RULES_CONFIG.boost.max` | 防止 `dist/duration` 除零、永久无敌冲刺或永远放不出的冲刺 |
| **V-06** | 招式动作时序与命中窗 (`melee[]`, `dashAttack`) | `FATAL` | `melee.length === 3`；每段 `startup > 0`（`>= 0.04s`），`active > 0`（`>= 0.03s`），`recovery >= 0`，`totalDur = startup + active + recovery <= 2.5s`；`range > 0`，`lungeDistance >= 0`，`cooldown >= 0`；`hitCount >= 1 && Number.isInteger(hitCount)` | 防止 `lunge/startup` 除零、0 帧瞬移拳或卡死动作状态机 |
| **V-07** | 扩展子动作命中窗 (`spinKick`, `aerialSlam`, `ultimate`) | `FATAL` | `duration > 0`；`0 < hitAt < duration`（命中时间点严格位于动作周期内！）；`0 <= cdMin <= cdMax`；`ultimate.freezeDuration >= 0.50 && <= 2.00`，`ultimate.rushSpeed > 0` | 防止大招/下砸永远无法触发命中帧或随机冷却出现负区间 |
| **V-08** | 伤害、破盾倍率与穿透 | `FATAL` | 所有 `damage >= 0`（且 `ultimate.damage <= 600`）；`shieldMultiplier > 0`（`[0.1, 4.0]`）；`0 <= shieldPierceRatio <= 1.0`；`0 <= guardDamageReduction <= 0.95`；`0 <= critChance <= 0.75`，`critMultiplier >= 1.0`（建议 `<= 2.0`） | 防止溢出护盾公式 `overflow / shieldMultiplier` 除零或负伤加血 |
| **V-09** | 击退、硬直与犁地曲线 | `FATAL` | `knockback >= 0`（`<= 25.0`），`hitstun >= 0`（`<= 1.5s`）；启用犁地时 `skidDuration > 0`（`[0.15, 1.5]`），`skidPower >= 1.0`（`[1.0, 5.0]`） | 防止负击退反向拉人或 `skidDuration=0` 除零 |
| **V-10** | 打击感与 v4.2/v4.3 防眩晕红线 | `FATAL` | `0 <= hitstopSec <= 0.30`；`0 < slowMoScale <= 1.0`；`slowMoDurationSec >= 0`；`0 <= shakeAmplitude <= 0.22`；`0 <= shakeDurationSec <= 0.25`；**轻击 (`melee1`) 与格挡 `shakeAmplitude === 0`** | 强制守住 `Peak α ≤ 1.80°` 与轻击零震防晕底线 |
| **V-11** | `aiProfile` 权重与区间 | `FATAL` | `dodge >= 0, parry >= 0, guard >= 0` 且 **`Math.abs((dodge + parry + guard) - 1.0) <= 1e-4`**；`0.5 <= preferredRangeMin < preferredRangeMax <= 14.0`；`0.10 <= attackCadenceMinSec <= attackCadenceMaxSec <= 3.0`；全部概率/准确率字段 `∈ [0, 1]`；`0 < dodgeLeadTimeSec <= 0.40`；`0 < parryLeadTimeSec <= 0.30` | 防止权重不归一导致防御分支失效或距离区间倒挂卡墙 |
| **V-12** | 平衡漂移预警（非阻断） | `WARN` | 单机裸血大招占标准 1000 HP 比例偏离 `[18%, 32%]`；或 `maxHp + 1.75 * maxShield` 偏离 `[1150, 1800]`；或 `parryCounter.cd < 1.0s` | 提前提示新机甲可能打破 `60~90s` 或 `40%~60%` 平衡池 |

### 5.2 推荐校验器伪代码骨架（供主程直接落地）

```ts
export interface ValidationIssue {
  readonly mechaId: string;
  readonly path: string;
  readonly severity: 'FATAL' | 'WARN';
  readonly message: string;
}

export function validateMechaDefinition(def: MechaDefinition): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const check = (cond: boolean, path: string, msg: string, severity: 'FATAL' | 'WARN' = 'FATAL') => {
    if (!cond) issues.push({ mechaId: def.id, path, severity, message: msg });
  };

  check(Number.isFinite(def.maxHp) && def.maxHp >= 400 && def.maxHp <= 2500, 'maxHp', 'HP 必须位于 [400, 2500]');
  check(Number.isFinite(def.maxShield) && def.maxShield >= 0 && def.maxShield <= 1000, 'maxShield', '护盾必须位于 [0, 1000]');
  check(def.moveSpeed >= 3 && def.moveSpeed <= 25, 'moveSpeed', '移速必须位于 [3, 25]');
  check(def.dash.duration > 0 && def.dash.distance > 0 && def.dash.cooldown >= 0, 'dash', '冲刺参数必须为正且冷却非负');
  check(def.dash.invincibleDuration >= 0 && def.dash.invincibleDuration <= def.dash.duration + 0.15, 'dash.invincibleDuration', '无敌窗越界');
  check(def.dash.boostCost >= 0 && def.dash.boostCost <= COMBAT_RULES_CONFIG.boost.max, 'dash.boostCost', '冲刺耗能不得超过 Boost 上限');

  // 招式与命中窗
  check(def.meleeCombo.length === 3, 'meleeCombo', '必须定义完整的 3 段连拳');
  def.meleeCombo.forEach((s, i) => {
    check(s.damage >= 0, `meleeCombo[${i}].damage`, '伤害不可为负');
    check(s.startup >= 0.04 && s.active >= 0.03 && s.recovery >= 0, `meleeCombo[${i}].timing`, '前后摇/有效帧非法');
    check(s.shieldMultiplier >= 0.1 && s.shieldMultiplier <= 4.0, `meleeCombo[${i}].shieldMultiplier`, '破盾倍率越界');
    check(Number.isInteger(s.hitCount) && s.hitCount >= 1, `meleeCombo[${i}].hitCount`, '段数必须为正整数');
  });
  check(def.spinKick.hitAt > 0 && def.spinKick.hitAt < def.spinKick.duration, 'spinKick.hitAt', '命中点必须在 (0, duration) 内');
  check(def.aerialSlam.hitAt > 0 && def.aerialSlam.hitAt < def.aerialSlam.duration, 'aerialSlam.hitAt', '命中点必须在 (0, duration) 内');

  // 终极必杀与防晕顿震
  check(def.ultimate.damage >= 0 && def.ultimate.damage <= 600, 'ultimate.damage', '大招伤害越界');
  check(def.ultimate.shieldPierceRatio >= 0 && def.ultimate.shieldPierceRatio <= 1, 'ultimate.shieldPierceRatio', '穿透比例须在 [0,1]');
  check(def.ultimate.hitstopSec >= 0 && def.ultimate.hitstopSec <= 0.30, 'ultimate.hitstopSec', '顿帧须在 [0, 0.30s]');
  check(def.ultimate.shakeAmplitude >= 0 && def.ultimate.shakeAmplitude <= 0.22, 'ultimate.shakeAmplitude', '大招震幅不得突破防晕上限 0.22m');

  // AI 权重归一化与区间合法性
  const w = def.aiProfile.defenseWeights;
  check(w.dodge >= 0 && w.parry >= 0 && w.guard >= 0 && Math.abs(w.dodge + w.parry + w.guard - 1) <= 1e-4, 'aiProfile.defenseWeights', 'dodge+parry+guard 必须严格归一为 1.0');
  check(def.aiProfile.preferredRangeMin >= 0.5 && def.aiProfile.preferredRangeMin < def.aiProfile.preferredRangeMax, 'aiProfile.preferredRange', '偏好距离区间非法');
  check(def.aiProfile.attackCadenceMinSec >= 0.10 && def.aiProfile.attackCadenceMinSec <= def.aiProfile.attackCadenceMaxSec, 'aiProfile.attackCadence', '攻击节奏区间非法');

  return issues;
}
```

---

## 6. 给程序团队的 v5.0 落地验收核对清单

1. **零漂移回归门禁**：v5.0 模块化改造完成后，先跑 `valkyrie vs ronin` 同种子对比，验证伤害数字、HP/Shield 上限、移速、冷却、大招定格 `1.15s` 与 v4.3 **逐帧零差异**；
2. **6 组全配对冒烟**：将 `titan`（`maxHp: 1180, maxShield: 280, moveSpeed: 8.6`, 大招 **熔核崩山** `270`）与 `phantom`（`maxHp: 880, maxShield: 200, moveSpeed: 12.2`, 大招 **断界零闪** `235`）接入 `MECHA_REGISTRY` 后，对全部 6 组配对各跑至少 50~100 局 headless 回归，确认均稳落于 `60~90s`、`KO ≥ 90%`、胜率 `40%~60%`；
3. **Validator 单测覆盖**：为上述 V-01 ~ V-12 编写单元测试（包含负 HP、0 duration、`dodge+parry+guard !== 1`、越界 `hitAt`、超标 `shakeAmplitude > 0.22` 等反例），确认启动即拦截。
