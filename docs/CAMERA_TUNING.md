# 《AEGIS ZERO // 机甲决斗》镜头动力学参数与事件频次审计调优方案 (CAMERA_TUNING)

> **版本**：`v1.0`（《杀破狼》2005 巷战“稳·准·狠”轨道运镜对齐专项）  
> **审计角色**：资深战斗数值策划（Combat Balance Designer）  
> **审计范围（只读）**：[`src/core/DirectorCamera.ts`](../src/core/DirectorCamera.ts)、[`src/core/BattleEngine.ts`](../src/core/BattleEngine.ts)、[`src/core/MechaAI.ts`](../src/core/MechaAI.ts)、[`src/config/balance.ts`](../src/config/balance.ts)  
> **核心结论**：当前眩晕感并非由单点 Bug 引起，而是 **① Storyboard 全程每帧无阻尼硬锁 (`hardCutThisFrame = true`) 导致 `180°~1000°/s` 瞬时甩镜**、**② 72 秒内多达 `120~165` 次震屏注入导致全片 `42%~58%` 时间处于高频抖动**、**③ L0 贴身区无角滞后（Hysteresis）180° 越轴跳变**、**④ 每 ~3 秒一次的“轰飞犁地 + 26.7 m/s 自动冲刺回切”零死区拉扯** 以及 **⑤ FOV 抽搐式呼吸（峰值 `30°~55°/s`）** 五重动力学共振叠加所致。

---

## 1. 现状数值账本（精确行号与 72 秒单局量化核算）

### 1.1 `DirectorCamera.ts` 核心动力学现状账本

| 痛点类别 | 代码位置（精确行号） | 当前参数 / 逻辑 | 动力学定量后果 | 致晕等级 |
| :--- | :--- | :--- | :--- | :---: |
| **Storyboard 全程每帧硬锁（零阻尼）** | [`DirectorCamera.ts:464-491`](../src/core/DirectorCamera.ts#L464-L491)（核心 **L477-479**），[`L544-549`](../src/core/DirectorCamera.ts#L544-L549)，[`L676-707`](../src/core/DirectorCamera.ts#L676-L707) | 整个 Storyboard 存续期**每帧强制 `hardCutThisFrame = true`**，直接 1:1 写入 `frameFight()` 计算出的未滤波机位与 `orbitAzimuth`（L706） | ① 切入首帧（如 `roninUltimate` 强制 `side=1, angle=125°` L686-688）单帧瞬甩 **`60°~180°`**；② `aerial_slam` / `ult_active` 擦肩错位时背景以 **`120°~400°/s`** 狂甩；③ 大招突进→轰飞 12m 期间相机无阻尼抽拉 **`15~28 m/s`** | **P0 极危** |
| **L0 近距无滞后 180° 翻转** | [`DirectorCamera.ts:616-625`](../src/core/DirectorCamera.ts#L616-L625) | `closeWeight = 1 - smoothstep(sepDist, 3.0, 6.0)`；`if (Math.cos(sideAzimuth - this.orbitAzimuth) < 0) sideAzimuth += Math.PI`（**零角滞后阈值**），阻尼 `lambda = lerp(2.6, 4.5, closeWeight)` | 双机 95% 时间处于 `2.2~4.5m` 肉搏圈，`closeWeight ∈ [0.5, 1.0]`；一旦侧闪擦肩（`26.7 m/s`）掠过 `±90°` 临界线，`sideAzimuth` 阶跃翻转 `180°`，`lambda=4.5` 首帧角速度峰值达 **`250°~405°/s`** | **P0 极危** |
| **高频三轴持续震屏** | [`DirectorCamera.ts:219-225`](../src/core/DirectorCamera.ts#L219-L225)，[`L720-741`](../src/core/DirectorCamera.ts#L720-L741) | `addShake` 满足 `amp >= shakeAmplitude * 0.7` 即续时；`shakePhase += dt * 58`（主频 **`9.2~26.7 Hz`** 三轴全向位移），衰减仅二次多项式 `(t/T)^2` | 在 `camDist ≈ 6.2m` 近距下：`0.16m` 轻拳震动 = **`±1.5°` 视场晃动**；`0.55m` 破盾 = **`±5.1°`**；`0.85m` KO = **`±7.8°`**。与高频命中叠加，全片 **42%~58%** 时长持续抖动 | **P0 极危** |
| **零死区目标硬拽 + 攻防权重阶跃** | [`DirectorCamera.ts:599-610`](../src/core/DirectorCamera.ts#L599-L610)，[`L659-660`](../src/core/DirectorCamera.ts#L659-L660) | 无目标死区（Deadzone = `0m`）；`lastAttacker` 互换时 `p1Weight` 在 `0.54` ↔ `0.46` **阶跃跳变 `8%`**；`targetLambda = 10.5`，`posLambda = 6.4 / 8.2` | 贴身互换出拳每秒 1~2 次，每次焦点瞬跳 `0.25~0.65m` 并被 `targetLambda=10.5` 高频硬拽，画面产生细碎“高频抖动/手抖感” | **P1 高危** |
| **速度前馈 + 距离抽拉共振** | [`DirectorCamera.ts:628-637`](../src/core/DirectorCamera.ts#L628-L637) | `baseDist` 随 `sepDist` (`2.6~10.8m`) 在 `6.2~9.2m` 剧烈变化，叠加速度前馈 `openingSpeed * 0.16`（上限 `2.5m`）与 `breakZoomPunch * 0.1` | 每次重击轰飞犁地（`7~12m`）→ 自动冲刺杀回，相机在 `0.9s` 内来回抽拉 `3.5~5.0m`（线速度 `8~14 m/s`） | **P1 高危** |
| **永久正弦晃船漂移** | [`DirectorCamera.ts:613-614`](../src/core/DirectorCamera.ts#L613-L614) | `gentleDriftPhase += dt * 0.19`，叠加 `±8.5°` 永动正弦偏角 | 即使双机对峙静止，地平线与楼顶边缘也在不停左右漂移，放大晕船感 | **P2 中危** |
| **FOV 多源叠加抽搐** | [`DirectorCamera.ts:210-212`](../src/core/DirectorCamera.ts#L210-L212)，[`L355`](../src/core/DirectorCamera.ts#L355)，[`L476`](../src/core/DirectorCamera.ts#L476)，[`L542-555`](../src/core/DirectorCamera.ts#L542-L555)，[`L650-658`](../src/core/DirectorCamera.ts#L650-L658) | 基础 `43.2°`，冲刺 `+2.6°`，犁地 `+1.6°`，每次重击 `fovPunchDeg +3.5°`（衰减 `lambda=12`），破盾 `-1.8°`，大招硬切 `38°/40°/44°` | 冲刺+重击叠加瞬间 FOV 跳变 **`+6.1°`**，峰值变化率 **`30°~55°/s`**，配合距离推拉产生强烈 Vertigo 晕眩 | **P1 高危** |
| **Roll（倾斜角）配置雷区** | [`DirectorCamera.ts:359,554,575-581`](../src/core/DirectorCamera.ts#L359)；[`balance.ts:1467`](../src/config/balance.ts#L1467) | 当前运行时 `desiredRoll` 恒为 **`0°`**（实测 Roll 峰值 `0°`），但 `CAMERA_CONFIG.parryZoom.dutchRollDeg` 仍残留 **`15.0°`** | 当前未触发 Roll 致晕，但配置表残留 `15°` 隐患，若后续接入将直接引爆地平线倾斜眩晕 | **P2 预防** |

---

### 1.2 `BattleEngine.ts` 全部镜头事件、震屏与高频拉扯现状账本（按 72s 单局估算）

| 事件 / 动作类型 | 精确行号 | 切镜 (`triggerEvent`) | 震屏 (`amp / dur`) | 冷却 / 频控 | 72s 单局估算频次 | 单局累计震屏时长 / 备注 |
| :--- | :--- | :---: | :---: | :---: | :---: | :--- |
| **轻/中近战命中** | [`L1799-1806`](../src/core/BattleEngine.ts#L1799-L1806) | 无 | `0.16m / 0.14s` | 无冷却 | **55 ~ 75 次** | **`~8.5 ~ 10.5s`**（最大连续抖动源！） |
| **普通格挡受击** | [`L1746`](../src/core/BattleEngine.ts#L1746) | 无 | `0.10~0.16m / 0.12s` | 无冷却 | **25 ~ 40 次** | **`~3.0 ~ 4.8s`**（格挡本身也震！） |
| **重击命中（3段/飞踢/下砸/大招）** | [`L1779`](../src/core/BattleEngine.ts#L1779)，[`L1786-1793`](../src/core/BattleEngine.ts#L1786-L1793) | 无（附带 `FOV +3.5°`） | `0.34m / 0.22s` | 无冷却 | **20 ~ 28 次** | **`~4.4 ~ 6.2s`** + **24 次 FOV 猛抽** + 每次必触发 `7.2~12m` 犁地滑行 |
| **破盾 (`armor_break`)** | [`L1674`](../src/core/BattleEngine.ts#L1674)，[`L1676-1684`](../src/core/BattleEngine.ts#L1676-L1684) | 不切镜（`breakZoomPunch=0.75`） | **双重注入**：`0.55m / 0.35s` + `0.55m / 0.39s` | 随护盾重启 | **4.5 ~ 5.0 次** | **`~1.8 ~ 2.0s`**（`±5.1°` 剧震 + 距离急推 `10%`） |
| **核心碎裂 (`core_shatter`)** | [`L1609`](../src/core/BattleEngine.ts#L1609)，[`L1621-1630`](../src/core/BattleEngine.ts#L1621-L1630) | 不切镜（`breakZoomPunch=1.0`） | **双重注入**：`0.60m / 0.38s` + `0.60m / 0.39s` | 每机 1 次 | **~1.9 次** | **`~0.75s`**（`±5.5°` 剧震 + 震退 `6.8m` 犁地） |
| **完美弹反 (`perfect_parry`)** | [`L1864`](../src/core/BattleEngine.ts#L1864)，[`L1895-1911`](../src/core/BattleEngine.ts#L1895-L1911) | **硬切 Storyboard** (`0.75s`, prio=1) | **双重注入**：`0.36m / 0.26s` + `0.36m / 0.49s` | 单机 CD `8.2s` | **1.5 ~ 2.0 次** | **`~0.85s`**（切镜 `1.3s`；与后继反击拳连震） |
| **凌空下砸 (`aerial_slam`)** | [`L2186`](../src/core/BattleEngine.ts#L2186)，[`L2212-2224`](../src/core/BattleEngine.ts#L2212-L2224)，[`L2735`](../src/core/BattleEngine.ts#L2735) | **硬切 Storyboard** (`0.70s` 截断, prio=2) | **三连注入**：起跳 `0.22m/0.55s` + 砸地 `0.42m/0.28s` + 命中 `0.34m/0.22s` | 单机 CD `11.5~14s`，`overheadCamCooldown=14s` | 施放 **6~8 次**，切镜 **3~4 次** | **`~3.5 ~ 4.5s`**（起跳俯冲高速越顶是头号甩镜源！） |
| **双拳角力 (`fist_clash`)** | [`L2244-2246`](../src/core/BattleEngine.ts#L2244-L2246)，[`L2306-2315`](../src/core/BattleEngine.ts#L2306-L2315)，[`L2780`](../src/core/BattleEngine.ts#L2780)，[`L2805`](../src/core/BattleEngine.ts#L2805) | **硬切 Storyboard** (`1.25s`, prio=2) | 起手 `0.34m/0.55s` + 每 `0.055s` 注入 `0.14m/0.08s` (×14) + 震开 `0.42m/0.30s` | CD `30~36s`，上限 `3` 次 | **1.8 ~ 2.2 次** | **`~2.5s`**（1.25s 内连续高频震动无喘息） |
| **终极必杀 (`ult_startup` / `active`)** | [`L2466-2474`](../src/core/BattleEngine.ts#L2466-L2474)，[`L3147`](../src/core/BattleEngine.ts#L3147) | **硬切 Storyboard** (`2.17s`, prio=3) | 起手 `0.22m/0.55s` + 轰中 `0.55m/0.38s` + 伤害 `0.34m` | 能量驱动 | **~2.0 次** | **`~1.9s`**（切镜 `4.3s`，含 `36m/s` 突进 + `12m` 轰飞无阻尼狂拉） |
| **撞墙弹回 / 过载 / 开场 / KO** | [`L925`](../src/core/BattleEngine.ts#L925)，[`L1309`](../src/core/BattleEngine.ts#L1309)，[`L3250`](../src/core/BattleEngine.ts#L3250)，[`L3323-3336`](../src/core/BattleEngine.ts#L3323-L3336) | KO **硬切 Storyboard** (`2.78s`, prio=4) | 撞墙 `0.32m/0.22s`；过载 `0.28m/0.32s`；开场 `0.32m/0.26s`；KO 双重 `0.85m/0.65s` | 撞墙单机 CD `4s` | 撞墙 3~5 次 + 其余各 1 次 | **`~2.2s`** |

#### 72 秒单局现状汇总仪表盘（致晕核心指标）
- **总事件切镜（硬切 Storyboard）次数**：**`9 ~ 11` 次 / 局**（其中 `aerial_slam` `3~4` 次 + `fist_clash` `2` 次 + `perfect_parry` `1.6` 次 + `ult_startup` `2` 次 + `ko` `1` 次），累计 Storyboard 刚性无阻尼锁镜时长 **`10 ~ 13 秒`**（且每次切入/切出产生 2 次突变 = **`18 ~ 22` 次画面跳变**）。
- **总震屏触发次数 / 活跃总秒数**：**`120 ~ 165` 次 / 局**，去重重叠后累计活跃震屏时间约 **`30 ~ 42 秒`**（占整局 **`42% ~ 58%`**！）。
- **峰值角速度（`ω_yaw`）**：Storyboard 切入首帧瞬时等效 **`3600°~10800°/s`**；常规 L0 近距越轴切换峰值 **`250°~405°/s`**；Storyboard 擦肩过程 **`120°~400°/s`**。
- **Roll（倾斜角）峰值**：运行时当前 `0°`（但 `balance.ts:1467` 残留 `15.0°` 未清理）。
- **FOV 峰值变化率**：**`30°~55°/s`**（单局重击 FOV 抽搐 ~24 次 + 冲刺 FOV 抽搐 ~35 次）。

---

### 1.3 `src/config/balance.ts` 专项排查结论
- **战斗核心数值（HP `1000/960`、护盾 `315/320`、伤害、必杀充能 `1.97/局`、弹反 `1.57/局`、时长 `71.7s`、胜率 `52.5%/47.5%`）**：**完全健康，本轮严禁修改，保持 100% 平衡锁定**。
- **高频拉扯源定位**：`balance.ts` 的常规冲刺冷却 (`0.42~0.45s`) 与冲刺距离 (`5.8~6.2m`) 本身合理；造成“橡皮筋拉扯镜头”的主因位于 **`BattleEngine.ts` 硬编码的 `SKID_KNOCKBACK` 距离 (`7.2~12.0m`) + `skidAutoDashAfter` (`L2855-2861`) 每次轰飞后强制免费 `26.7 m/s` 冲刺回切**，叠加 `DirectorCamera.ts` 的 **零死区紧跟 + 速度前馈距离急抽**。**只需在相机层引入死区 + 最大线速度限幅 + 柔和距离包络，即可在不改动任何战斗位移/平衡的前提下彻底消除橡皮筋晕眩感！**
- **`balance.ts` 仅需对齐的镜头/震屏配置字段**（供后续程序落地时一并同步）：`COMBAT_FEEL_CONFIG.*.shakeAmplitude / shakeDurationSec` 与 `CAMERA_CONFIG.parryZoom.dutchRollDeg`（改为 `0`）。

---

## 2. 推荐目标参数表（《杀破狼》2005 巷战“稳·准·狠”运镜语法）

> **核心美学铁律**：**机位像架在巷子一侧的钢轨摄影车（Track-Lock Dolly）——地平线死锁 `0°`、死守 180° 轴线不越轴、小动作靠死区纹丝不动、打击感靠“顿帧 + 拳锋火星 + 60~110ms 短促单冲震动”而非连绵摇晃、特写切镜克制稀疏且绝不每帧刚性狂甩！**

### 2.1 L0 常规稳态轨道 Dolly 动力学参数

| 参数名 | 当前值 | **推荐目标值** | 物理意义与防晕作用 |
| :--- | :---: | :---: | :--- |
| **目标焦点死区半径 (`targetDeadzoneRadius`)** | `0m`（无） | **`0.85m`**（软死区过渡宽 `0.45m`） | 过滤贴身互拳 `0.3~0.85m` 高频重心微移与攻防权重微调，小幅进退时镜头纹丝不动 |
| **攻防焦点偏置 (`attackerBias`) & 平滑阻尼** | `±4%` 阶跃硬跳 | **`±3%`（`0.53 / 0.47`），独立低通 `lambda = 2.2`** | 彻底消除 `lastAttacker` 互换瞬间焦点 `0.48m` 阶跃抖动 |
| **焦点位置跟踪阻尼 (`targetLambda`)** | `10.5`（过硬） | **`4.2`**（SmoothDamp 等效 `0.24s`） | 吸收高频受击微弹与冲刺瞬变 |
| **相机位置跟踪阻尼 (`posLambda`)** | `6.4 ~ 8.2` | **`3.2`**（冲刺/轰飞期封顶 **`3.8`**） | 钢轨车厚重惯性感，杜绝急停急起 |
| **相机最大线速度 (`maxCamLinearSpeed`)** | 无上限（峰值 `28 m/s`） | **`7.5 m/s`**（轰飞回切缓冲上限 `9.5 m/s`） | 彻底消灭“犁地轰飞→冲刺杀回”的橡皮筋推拉过山车 |
| **相机最大水平角速度 (`maxYawSpeedDeg`)** | 无上限（峰值 `405°/s`） | **常规 `28°/s`**，Storyboard 内部 **`22°/s`** | **防晕第一铁律**：将全片背景角速度死锁在人类前庭极度舒适区 (`< 35°/s`) |
| **相机最大俯仰角速度 (`maxPitchSpeedDeg`)** | 无上限 | **`18°/s`** | 凌空下砸高跃 `4.2m` 时平滑仰拍跟镜，绝不上下猛点 |
| **常规距离包络 (`camDist`)** | `6.2 ~ 9.2m` + 速度前馈 `2.5m` | **`7.4 ~ 10.2m`**（**关闭 `openingSpeed` 速度前馈**，距离变化独立阻尼 `distLambda = 2.4`，最大变距率 **`≤ 2.8 m/s`**） | 略退 1.0m 让双机全身功夫拳脚与下盘步伐完整入画，同时把同幅震动的等效视场角再降 `18%` |
| **相机高度 (`camY`)** | `1.75 ~ 2.55m` | **`1.85 ~ 2.35m`**（凌空下砸仰跟上限 `2.85m`） | 保持《杀破狼》低平视压迫感，减少垂直颠簸 |
| **正弦呼吸漂移 (`gentleDriftAmpDeg`)** | `±8.5°` 永动 | **`0°`**（完全取消，或极微 `±1.5°` 且仅在双方静止 `> 1.5s` 时启用） | 彻底消灭“坐在小船上左右晃”的持续晕船感 |

### 2.2 180° 轴线锁定与角滞后（Hysteresis）防越轴机制

彻底废弃 `DirectorCamera.ts:622` 无滞后的 `cos < 0` 瞬间 `+180°` 翻转，改用**带滞后死区的轴线锁定状态机**：

| 参数名 | **推荐目标值** | 机制说明 |
| :--- | :---: | :--- |
| **轴线冻结间距 (`axisFreezeDist`)** | **`3.2m`** | 当双机间距 `sepDist < 3.2m`（贴身绕步/擦肩换位期），**完全冻结 `stablePairAngle` 与 `orbitAzimuth` 更新**，只做横移平移跟随，从物理上 100% 杜绝擦肩甩镜！ |
| **轴线慢跟区间 (`axisTrackDistRange`)** | **`3.2m ~ 7.5m`** | 仅当双机拉开超过 `3.2m` 才缓慢恢复轴线微调，`trackLambda = 0.65 * clamp((sepDist - 3.2)/4.3, 0, 1)`，且受 **`maxYawSpeedDeg = 28°/s`** 硬限幅 |
| **180° 换侧滞后阈值 (`sideFlipHysteresisDeg`)** | **`125°` 触发 / `55°` 复位**（滞后带宽 **`70°`**） | 仅当新法向与当前机位夹角连续超过 **`125°`**（且双机已拉开 `sepDist > 4.2m` 并维持 **`≥ 0.60s`** `sideFlipConfirmSec`）才允许换侧；换侧时仍受 `maxYawSpeedDeg` 约束平滑绕行，**绝不单帧跳变 `180°`**！ |
| **取消近距双轨道混切 (`closeWeight`)** | **删除 `closeWeight` 切轴逻辑** | 统一由 `stablePairAngle` 单一轴线驱动，彻底消除 `3.0~6.0m` 过渡带两套方位角打架抖动 |

### 2.3 Roll（荷兰角）与 FOV 动力学红线

| 维度 | 当前值 | **推荐目标值** | 归零/变化速率上限 |
| :--- | :---: | :---: | :--- |
| **常规战斗 Roll** | `0°` | **`0°`（严格水平地平线）** | 恒为 `0°` |
| **强爆点 Roll（弹反 / 大招 / KO）** | 运行时 `0°` / 配置 `15°` | **推荐 `0°`（硬上限 `≤ 1.5°`）** | 若启用 `≤ 1.5°` 微倾，切入阻尼 `6.0`，归零阻尼 `12.0`（`0.25s` 内归零），**必须将 `balance.ts:1467` `dutchRollDeg` 改为 `0`** |
| **常规基础 FOV (`baseFovDeg`)** | `43.2° ~ 46.5°` | **`43.0°`**（冲刺微放 `≤ +1.2°` 即 `44.2°`；**取消犁地与普通重击 `+3.5°` 抽搐**） | FOV 阻尼 `fovLambda = 4.5`，**硬限幅最大变率 `≤ 12°/s`** |
| **爆点最大 FOV 偏移 (`fovDelta`)** | `-5.2° ~ +6.1°` | **`[-2.5°, +1.8°]`**（全片总区间锁定在 **`40.5° ~ 44.8°`**） | 彻底消灭多莉变焦（Vertigo）眩晕感 |

---

### 2.4 震屏动力学重塑：短促单冲脉冲（取代 9~26Hz 持续摇晃）

1. **新震屏衰减公式**（替换 `DirectorCamera.ts:720-741` 的持续多频正弦摇晃）：
   - 改为 **单次快速指数衰减脉冲（Critically Damped Impulse）**：
     $$\text{mag}(t) = A \cdot e^{-k \cdot t}, \quad k \in [18, 28]\ \text{s}^{-1}$$
   - 主振荡频率压低并限为 **单半波~1.5 波收束**（`omega = 28~34 rad/s`），方向优先为 **受击冲击轴向 `70%` + 垂直 `30%`**（减少无规律 Z/横轴乱摇）。
2. **反雪崩叠加规则**（替换 `DirectorCamera.ts:219-225` 的 `0.7` 续震陷阱）：
   - **最小震屏间隔（Shake Cooldown）**：普通级震屏设全局冷却 **`0.35s`**（高优先级事件如破盾/大招/KO 可穿透）；
   - **严禁叠加延长**：新震屏仅在 `newAmp > currentRemainingMag * 1.15` 时替换，绝不把 `shakeTimer` 无休止续命！

### 2.5 全事件目标参数总表（覆盖全部 14 处事件源）

> 原则：**普通轻/中拳与普通格挡全面 `0` 震屏（靠顿帧 5~6 帧 + 拳锋火星 + 闷重音效打爽感）**；`aerial_slam` 改为 **L0 轨道平滑仰跟（不切镜）**；Storyboard **仅在进入第 1 帧允许单次安全切镜（或 0.18s 快速平滑入镜），存续期内彻底禁止 `hardCutThisFrame = true`**！

| 事件类型 | 是否切镜 (Storyboard) | `shakeIntensity` (m) | `shakeDuration` (s) | `decayRate` $k$ ($\text{s}^{-1}$) | `fovDelta` (°) | 目标距离 (m) | 镜头 `duration` (s) | 最小驻留 `minHold` (s) | 全局 `cooldown` (s) | 72s 预估频次 |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **轻 / 中拳命中** | 否 | **`0.00`**（零震） | `0` | — | `0°` | L0 | — | — | — | 65 次（**省掉 ~10s 抖动！**） |
| **普通格挡命中** | 否 | **`0.00`**（零震） | `0` | — | `0°` | L0 | — | — | — | 32 次（**省掉 ~4s 抖动！**） |
| **重击 3 段 / 旋风飞踢命中** | 否 | **`0.07`**（干脆微冲） | **`0.09`** | `26` | **`+0.8°`** | L0 | — | — | `0.40` | ~18 次（累计 `~1.6s`） |
| **撞墙弹回 (`wall_impact`)** | 否 | **`0.10`** | **`0.11`** | `24` | `0°` | L0 | — | — | `1.50` | ~3 次（累计 `~0.33s`） |
| **开场落地 / Overdrive** | 否 | **`0.10`** | **`0.14`** | `20` | `0°` | L0 | — | — | — | 各 1 次（累计 `~0.28s`） |
| **破盾 (`armor_break`)** | 否（仅微推 `0.5m`） | **`0.14`**（去重单次） | **`0.15`** | `20` | **`-1.2°`** | L0 (`-0.5m`) | — | — | `2.0` | ~4.8 次（累计 `~0.72s`） |
| **核心碎裂 (`core_shatter`)** | 否（仅微推 `0.7m`） | **`0.18`**（去重单次） | **`0.18`** | `18` | **`-1.5°`** | L0 (`-0.7m`) | — | — | `4.0` | ~1.9 次（累计 `~0.34s`） |
| **凌空下砸 (`aerial_slam`)** | **改为否（L0 仰跟不切镜！）** | 起跳 **`0`** / 砸地 **`0.14`** | **`0.14`** | `22` | **`+1.0°`**（砸地瞬态） | L0 (`camY → 2.8m`) | — | — | `2.0` | ~6 次（**消除 3~4 次最晕越顶切镜！**） |
| **完美弹反 (`perfect_parry`)** | **是（同侧平稳推进）** | **`0.12`**（去重单次） | **`0.14`** | `22` | **`-1.8°`** | `6.4m`（锁角速度 `≤18°/s`） | **`0.85`** | **`0.75`** | **`8.0`** | ~1.6 次 |
| **双拳角力 (`fist_clash`)** | **是（同侧稳机位）** | 起手 **`0.12`** / 持续 **`0.02`** (每 `0.12s`) / 震开 **`0.16`** | `0.12 / 0.06 / 0.16` | `22` | **`-2.0°`** | `6.8m`（完全静机位 `0°/s`！） | **`1.20`** | **`1.05`** | **`28.0`** | 1.5 ~ 2.0 次 |
| **终极必杀 (`ult_startup` / `active`)** | **是（同侧轨道跟拍，禁每帧硬锁）** | 起手 **`0.08`** / 轰中 **`0.22`** | `0.12 / 0.22` | `18` | 蓄力 **`-2.5°`** → 轰中 **`+1.5°`** | 蓄力 `6.2m` → 突进轰飞 `8.5~10.5m`（`posLambda=4.0`, `maxYaw=22°/s`） | **`2.10`** | **`1.80`** | **`10.0`** | ~2.0 次 |
| **终结 KO (`ko`)** | **是（缓慢低角推拉环绕）** | **`0.24`**（去重单次） | **`0.28`** | `14` | **`-2.0°`** | `7.8m`（恒速缓转 `≤ 20°/s`） | **`2.40`** | **`2.20`** | — | 1 次 |

> **全局防连切门控（新增）**：
> - `storyboardGlobalCooldown = 3.0s`（仅 `priority >= 3` 的 `ult_startup` 与 `priority = 4` 的 `ko` 可穿透冷却）；
> - `storyboardMinHold = 0.75s`（非 `ko` 禁止在 `0.75s` 内被同级事件打断重切）；
> - **取消全部 `applyHitFeedback` + `triggerEvent` 双重震屏注入**（统一由事件层单点调用 `addShake`）。

#### 调优后 72 秒单局预期动力学总账（对比现状）
- **总切镜（Storyboard）次数**：从 `9~11` 次降至 **`5 ~ 7` 次 / 局**（全部保留在最高潮的弹反 / 角力 / 必杀 / KO，且 **全程同侧不越轴、无每帧硬锁狂甩**）；
- **总震屏活跃占比**：从 **`42% ~ 58%`** 暴跌至 **`≤ 7.5%`**（72 秒内仅约 **`4.2 ~ 5.5 秒`** 干脆短促爆点冲击！）；
- **单次震屏峰值视场角**：从 `±5.1°~7.8°` 压降至 **`±1.0°~1.8°`**（有沉重铁拳冲击感，零生理眩晕！）。

---

## 3. 验证公式与 QA 自动化量化阈值（Headless 仿真断言规范）

QA 团队可在 headless 60Hz 仿真（或 Playwright 采样 `directorCam.camera` 每帧姿态，至少连跑 **10 局完整对局**）中按以下确定性公式采样并自动判定 PASS / FAIL：

### 3.1 离散采样数学公式（步长 $\Delta t = 1/60\text{ s}$，索引 $i = 1 \dots N$）

1. **瞬时水平航向角速度 $\omega_{\text{yaw}, i}$ 与俯仰角速度 $\omega_{\text{pitch}, i}$**（单位：`deg/s`）：
   - 取相机前向单位向量 $\mathbf{f}_i = \text{normalize}(\text{target}_i - \text{pos}_i)$：
   $$\psi_i = \text{atan2}(f_{x,i}, f_{z,i}), \quad \theta_i = \text{asin}(\text{clamp}(f_{y,i}, -1, 1))$$
   $$\omega_{\text{yaw}, i} = \frac{|\text{wrapAngle}(\psi_i - \psi_{i-1})|}{\Delta t} \cdot \frac{180}{\pi}, \quad \omega_{\text{pitch}, i} = \frac{|\theta_i - \theta_{i-1}|}{\Delta t} \cdot \frac{180}{\pi}$$
   *注：若允许某次显式“单帧剪辑硬切”标记 `isIntentionalCut[i] = true`，该单帧单独计入 `hardCutCount` 并检验其换侧夹角 $\Delta\psi_{\text{cut}} \le 75^\circ$（禁止越轴 `> 105°`），其余所有连续帧参与 `P95` / `Peak` 统计。*

2. **每秒航向翻转次数（Yaw Reversal Rate, `Hz`）**：
   - 统计连续有效旋转（$|\Delta\psi_i| > 0.08^\circ$）中符号反转 $\text{sign}(\Delta\psi_i) \cdot \text{sign}(\Delta\psi_{i-1}) < 0$ 的总次数 $N_{\text{flip}}$：
   $$R_{\text{flip}} = \frac{N_{\text{flip}}}{T_{\text{match}}}$$
   *物理意义：直接捕捉“左右来回抽搐晃镜 / 反复越轴摇摆”！*

3. **相机总震屏时长占比（Shake Duty Cycle）与视场角抖动峰值**：
   $$\text{ShakeDuty} = \frac{1}{N} \sum_{i=1}^{N} \mathbb{I}\!\left(\|\mathbf{s}_i\| > 0.015\text{ m}\right)$$
   $$\alpha_{\text{shake}, i} = \arctan\!\left(\frac{\|\mathbf{s}_i\|}{\|\text{target}_i - \text{pos}_i\|}\right) \cdot \frac{180}{\pi}$$

4. **相机线速度 $v_{\text{cam}, i}$、FOV 变化速率 $\dot{\text{FOV}}_i$ 与地平线 Roll 峰值**：
   $$v_{\text{cam}, i} = \frac{\|\mathbf{p}_i - \mathbf{p}_{i-1}\|}{\Delta t}, \quad \dot{\text{FOV}}_i = \frac{|\text{FOV}_i - \text{FOV}_{i-1}|}{\Delta t}$$
   $$\text{Roll}_i = \left|\text{atan2}\!\left(\mathbf{u}_i \cdot \mathbf{r}_{\text{world}, i},\ \mathbf{u}_i \cdot \mathbf{u}_{\text{world}, i}\right)\right| \cdot \frac{180}{\pi}$$
   其中 $\mathbf{r}_{\text{world}, i} = \text{normalize}(\mathbf{f}_i \times \mathbf{e}_y)$，$\mathbf{u}_{\text{world}, i} = \mathbf{r}_{\text{world}, i} \times \mathbf{f}_i$，$\mathbf{u}_i$ 为相机实际 `up` 向量。

### 3.2 QA 自动化回归验收阈值表（10 局全量均值 & 单局红线）

| 指标名称 | 现状估算（问题态） | **QA PASS 均值目标** | **单局硬红线 (FAIL 门槛)** | 防晕对应项 |
| :--- | :---: | :---: | :---: | :--- |
| **连续帧 P95 水平角速度 (`P95 ω_yaw`)** | `~95 ~ 160°/s` | **`≤ 24°/s`** | `> 32°/s` | 轨道稳态平滑性 |
| **连续帧峰值水平角速度 (`Peak ω_yaw`)** | `~250 ~ 405°/s` | **`≤ 36°/s`** | `> 50°/s` | 严防近距甩镜与擦肩狂转 |
| **连续帧峰值俯仰角速度 (`Peak ω_pitch`)** | `~120 ~ 220°/s` | **`≤ 20°/s`** | `> 30°/s` | 凌空下砸仰跟平滑 |
| **航向翻转频率 (`R_flip`)** | `~1.8 ~ 3.2 次/s` | **`≤ 0.45 次/s`** | `> 0.70 次/s` | 杜绝左右高频手抖/漂移 |
| **180° 越轴跳变次数（单帧 $\Delta\psi > 105^\circ$）** | `~4 ~ 9 次/局` | **`0 次/局`** | `≥ 1 次` | 死守 180° 轴线铁律 |
| **连续帧 P95 / 峰值线速度 (`v_cam`)** | `P95 ~11m/s`, `Peak ~28m/s` | **`P95 ≤ 5.5 m/s` · `Peak ≤ 9.5 m/s`** | `Peak > 12.0 m/s` | 消除轰飞冲刺橡皮筋拉扯 |
| **震屏活跃时长占比 (`ShakeDuty`)** | `42% ~ 58%` | **`≤ 8.0%`** | `> 12.0%` | 消除持续高频抖动晕眩 |
| **震屏等效视场角峰值 (`Peak α_shake`)** | `±5.1° ~ ±7.8°` | **`≤ 1.8°`** | `> 2.4°` | 控制近景震屏生理舒适度 |
| **Roll 地平线倾斜峰值 (`Peak Roll`)** | `0°`（配置隐患 `15°`） | **`0.0°`**（绝对水平） | `> 1.5°` | 严守《杀破狼》平直地平线 |
| **FOV P95 / 峰值变化率 (`FOV Rate`)** | `Peak 30°~55°/s` | **`P95 ≤ 4°/s` · `Peak ≤ 12°/s`** | `Peak > 18°/s` | 杜绝 Vertigo 变焦眩晕 |
| **单局 Storyboard 切镜总次数** | `9 ~ 11 次/局` | **`5 ~ 7 次/局`** | `> 8 次/局` | 稀疏稀缺高潮，不碎片化 |
| **相邻切镜最小间隔 (`minCutGap`)** | `< 0.7s`（可覆盖重切） | **`≥ 3.0s`**（`KO` 例外） | `< 1.8s`（非 `KO`） | 保障人眼空间重构时间 |

---

## 4. 工程落地优先级建议（不改任何战斗平衡数值）

1. **Step 1（立即止晕 70%）**：移除 [`DirectorCamera.ts:479`](../src/core/DirectorCamera.ts#L479) Storyboard 期间每帧 `hardCutThisFrame = true`，改为全过程受 `maxYawSpeedDeg (22°/s)` 与 `posLambda (4.0)` 约束的平稳跟拍；取消 `aerial_slam` 硬切镜（[`BattleEngine.ts:2212-2224`](../src/core/BattleEngine.ts#L2212-L2224)）。
2. **Step 2（消除高频手抖与越轴）**：在 `DirectorCamera.ts` 落地 **`0.85m` 目标死区 + `3.2m` 轴线冻结 + `125°` 滞后换侧**，删除 `closeWeight` 越轴与 `±8.5°` 正弦漂移，把 `posLambda/targetLambda` 降至 `3.2 / 4.2` 并加线速度/角速度硬限幅。
3. **Step 3（收束震屏与 FOV）**：轻/中拳与普通格挡降为 `0` 震屏；消除 `applyHitFeedback + triggerEvent` 双重震屏注入；升级 `computeShakeOffset` 为高阻尼短脉冲（$k \in [18, 26]$）+ 全球冷却 `0.35s`；将 `balance.ts` `dutchRollDeg` 清零、取消重击 `+3.5°` FOV 抽搐。
4. **Step 4（QA 自动护栏）**：将 §3.2 全部 12 项阈值接入 headless 10 局回归测试，确保后续任何镜头迭代永不回退眩晕。
