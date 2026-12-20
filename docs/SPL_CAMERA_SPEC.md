# AEGIS ZERO // IRON CLASH — 《杀破狼》2005 巷战级电影运镜规范（SPL Camera Spec）

> **起草人**：电影导演兼摄影指导（Director & Director of Photography）  
> **核心问题**：用户实看数局后明确反馈——**“镜头有点问题吧，晃得头晕。对齐《杀破狼》电影里吴京和甄子丹巷战的运镜。”**  
> **权威参考**：《杀破狼》（SPL, 2005）甄子丹（警棍）vs 吴京（短刀）夜巷决战（导演：叶伟信 / 摄影：张东亮 / 动作设计：甄子丹）  
> **红线承接**：完整保留 [CINEMA_CRITIQUE.md](file:///D:/work/owland/docs/CINEMA_CRITIQUE.md) 已落地的全部视觉成果（零机身发光、仿生金属实感、雨夜楼顶双白环、稀缺 2.35:1 高潮黑边与橘金热熔火星），**绝不退回高空监控视角，绝不退回乱切闪屏**。本规范专攻**彻底消灭眩晕、重塑硬派动作电影“稳、准、狠”摄影语法**。

---

## 一、现状“晃得头晕”的 7 大代码级根因诊断

经逐行审阅现行 [DirectorCamera.ts](file:///D:/work/owland/src/core/DirectorCamera.ts)、[BattleEngine.ts](file:///D:/work/owland/src/core/BattleEngine.ts) 与 [balance.ts](file:///D:/work/owland/src/config/balance.ts)，观众之所以看几局就头晕，不是错觉，而是**6 种不同频率的镜头运动叠加在一起，同时轰炸观众前庭神经**：

### 病灶 1：分镜期间每帧 `hardCutThisFrame = true` —— 零阻尼 60Hz 刚体瞬移（最高致晕源！）
- **代码铁证**：[DirectorCamera.ts#L464-L486](file:///D:/work/owland/src/core/DirectorCamera.ts#L464-L486) 与 [DirectorCamera.ts#L676-L707](file:///D:/work/owland/src/core/DirectorCamera.ts#L676-L707)
  - 在 `this.storyboard` 活跃期间（覆盖 `perfect_parry`、`aerial_slam`、`fist_clash`、`ult_startup`、`ko`），**每一帧**都执行 `hardCutThisFrame = true`（L479），跳过一切 `lerp/damp`，直接 `this.currentPos.copy(this.desiredPos)`（L544-548）。
  - 同时 `frameFight()`（L678-706）每帧按**未经平滑的实时双机连线 `computeBattleAxes`、实时跳高 `airHeight`、实时距离 `fitDistance(...)`** 直接硬算机位——只要角色一突进、一起跳、一击退，背景整片摩天楼群就在 **0ms 内跟着物理帧率剧烈跳动抽搐**！

### 病灶 2：近身对拳触发“洗衣机离心机”高速公转 + 破坏 180° 轴线翻面
- **代码铁证**：[DirectorCamera.ts#L615-L625](file:///D:/work/owland/src/core/DirectorCamera.ts#L615-L625)
  ```ts
  const closeWeight = 1 - THREE.MathUtils.smoothstep(sepDist, 3.0, 6.0);
  if (closeWeight > 0 && sepDist > 0.25) {
    sideAzimuth = Math.atan2(p2.position.x - p1.position.x, p2.position.z - p1.position.z) - Math.PI * 0.5;
    if (Math.cos(sideAzimuth - this.orbitAzimuth) < 0) sideAzimuth += Math.PI;
  }
  this.orbitAzimuth = dampAngle(this.orbitAzimuth, idealAzimuth, lerp(2.6, 4.5, closeWeight), dt);
  ```
  - v4.0 是 95% 近身对拳（`sepDist` 长期在 `1.6m ~ 3.2m`），`closeWeight` 几乎恒为 **`1.0`**，`dampAngle` 追踪刚度飙升至 **`4.5`**！
  - 在 `1.8m` 距离上两人哪怕互相绕步 1 米，连线角度就会暴转 `35° ~ 90°`，摄影机紧追着这个角度高速甩动，**背景霓虹楼宇像滚筒洗衣机一样围绕观众旋转**！
  - 更致命的是 L622 的 `sideAzimuth += Math.PI` 与 [DirectorCamera.ts#L686](file:///D:/work/owland/src/core/DirectorCamera.ts#L686) 的 `shot.side = shot.event.type === 'ult_startup' ? 1 : ...` + L490 回写 `this.stablePairAngle`：**双机一互换身位或轮流放爆拳，180° 轴线直接翻面，左右站位突然颠倒，空间感瞬间崩塌！**

### 病灶 3：全天候高频 3 轴地震震屏 + 招式双倍叠震（整局 80% 时间都在抖！）
- **代码铁证**：
  - 震屏算法 [DirectorCamera.ts#L720-L741](file:///D:/work/owland/src/core/DirectorCamera.ts#L720-L741)：`shakePhase += dt * 58`，叠加 6 个非谐波高频 `sin/cos`（`10Hz ~ 27Hz`），在 X/Y/Z 三轴上持续拉扯；
  - 震屏参数严重超标（[balance.ts#L1086-L1141](file:///D:/work/owland/src/config/balance.ts#L1086-L1141) & [BattleEngine.ts](file:///D:/work/owland/src/core/BattleEngine.ts)）：
    - 每次轻拳：`0.12m / 0.12s`（6.5m 机位 ≈ `1.1°` 抖动）；每次格挡（L1746）：`0.10~0.16m / 0.12s`；
    - 每次重拳：`0.32m / 0.22s`（≈ `2.8°` 剧烈狂抖近四分之一秒！）；
    - 角力期间（L2780）：高频反复塞入 `0.14m / 0.08s`，推开瞬间（L2805）再来 `0.42m / 0.30s`；
    - 凌空下砸（L2735）：`0.42m / 0.28s`；撞墙（L3250）：`0.32m / 0.22s`；
    - 破盾 / 碎核：`0.55~0.60m / 0.35~0.38s`（≈ **`5.3°` 大地震**！）；必杀命中（L3147）：`0.55m / 0.38s`；KO：`0.85m / 0.65s`！
  - **双倍叠震 Bug**：[BattleEngine.ts#L1355](file:///D:/work/owland/src/core/BattleEngine.ts#L1355)（`applyHitFeedback`）调一次 `addShake`，紧接着 [DirectorCamera.ts#L228-L230](file:///D:/work/owland/src/core/DirectorCamera.ts#L228-L230)（`triggerEvent`）又调一次 `addShake(event.shakeIntensity, Math.min(0.55, event.duration * 0.65))`，把震屏硬拉长到 **0.55 秒**！在每 `0.3s` 就出一拳的对攻节奏里，**屏幕几乎从第 1 秒抖到 KO 没停过！**

### 病灶 4：常驻正弦晕船漂移（`±8.5°`）
- **代码铁证**：[DirectorCamera.ts#L613-L614](file:///D:/work/owland/src/core/DirectorCamera.ts#L613-L614)
  ```ts
  this.gentleDriftPhase += dt * 0.19;
  const gentleOffsetRad = Math.sin(this.gentleDriftPhase) * 8.5 * DEG2RAD;
  ```
  即便双机短暂对峙，摄影机也永不静止，背景一直像坐小船一样来回晃荡。

### 病灶 5：径向弹力溜溜球缩放 + FOV 泵动 + 焦点左右乒乓
- **代码铁证**：
  - [DirectorCamera.ts#L628-L637](file:///D:/work/owland/src/core/DirectorCamera.ts#L628-L637)：`camDist` 随每帧 `sepDist` 与瞬时分离速度 `openingSpeed * 0.16` 剧烈伸缩（`6.2m ↔ 11.5m`），叠加 `breakZoomPunch`；
  - [DirectorCamera.ts#L650-L658](file:///D:/work/owland/src/core/DirectorCamera.ts#L650-L658) + [BattleEngine.ts#L1779](file:///D:/work/owland/src/core/BattleEngine.ts#L1779)：每次冲刺、滑行、重拳都在狂泵 FOV（`42° ↔ 47°` + `triggerHitFovPunch(3.5)`）；
  - [DirectorCamera.ts#L599-L601](file:///D:/work/owland/src/core/DirectorCamera.ts#L599-L601)：`lastAttacker` 每次换手，目标点就以 `targetLambda = 10.5` 往左/往右硬拽 `8%` 间距——双机对拆一秒换手三次，屏幕就跟着左右抽筋三次！

### 病灶 6：切镜缺乏“最短停留时长”与“全局冷却”，打断对拳连贯性
- **代码铁证**：[BattleEngine.ts#L1903](file:///D:/work/owland/src/core/BattleEngine.ts#L1903)（弹反 `0.75s`）、[L2212](file:///D:/work/owland/src/core/BattleEngine.ts#L2212)（凌空下砸 `0.70s`，初始冷却仅 `7s`）、[L2306](file:///D:/work/owland/src/core/BattleEngine.ts#L2306)（角力）、[L2466](file:///D:/work/owland/src/core/BattleEngine.ts#L2466)（爆拳，且蓄力 `62°` ➔ 释放 `75°` ➔ 浪人 `125°` 俯冲角度连跳）——没有全局切镜冷却、没有主镜最短停留保护，且 `0.40s` 爆拳预兆（[BattleEngine.ts#L113](file:///D:/work/owland/src/core/BattleEngine.ts#L113)）完全未接入运镜蓄势，导致突然硬切极度突兀！

### 病灶 7：角力与大招结束瞬间的视野回跳
- **代码铁证**：[DirectorCamera.ts#L488-L491](file:///D:/work/owland/src/core/DirectorCamera.ts#L488-L491) 与 L688/L705——`storyboard` 结束瞬间突然退出 `hardCutThisFrame`，从高角度/偏角度强行 `lerp` 拽回 L0 侧拍，伴随视角拉扯与高度骤降。

---

## 二、《杀破狼》2005 巷战五大运镜法则 ➔ 3D 机甲决斗工程映射

为什么《杀破狼》夜巷里甄子丹和吴京每一秒都在高速贴身拆招，观众却**越看越清醒、越看越燃、丝毫不头晕**？核心就靠张东亮与甄子丹死守的这 **5 条硬派摄影铁律**：

### 法则 1：铁律级 180° 轴线锁定（The Alley Wall Principle）
- **电影原型**：巷战全程摄影机稳守巷子同一侧，甄子丹始终压在画面左侧、吴京始终顶在右侧；哪怕两人扭打互换站位，摄影机也**稳住不动、由人物自己走位完成左右互换**，绝不靠镜头绕背 180° 强行“掰回来”。
- **工程映射**：
  1. 维护唯一**全局主轴方位角 `masterAxisAzimuth`**（开局固定 `0`，对应 P1 在左、P2 在右的侧拍墙面）。
  2. **轴线锁死公式（硬死区 + 龟速随轴）**：
     - 计算当前双机连线法向的**同侧候选角 `candidateAzimuth`**（严格取与 `masterAxisAzimuth` 夹角 `< 90°` 的那一侧，**严禁 `+= Math.PI` 翻面**）；
     - 仅当 `sepDist >= 3.2m` **且** `|wrapAngle(candidateAzimuth - masterAxisAzimuth)| > 24°`（死区！）时，才允许 `masterAxisAzimuth` 以**硬限速 `MAX_AXIS_SLEW_RAD_PER_SEC = 18°/s`（`0.314 rad/s`）**缓慢追踪；
     - 在 `sepDist < 3.2m` 近身拆招时，**冻结 `masterAxisAzimuth` 纹丝不动（`0°/s`）！**
     - 结果：两人贴身绕步、换位、腾空飞踢时，**背景大楼稳如磐石**，观众一眼看清双方的闪避与步法，100% 消灭洗衣机眩晕！

### 法则 2：中景 / 全身景别优先（Medium-Full Mastery）
- **电影原型**：《杀破狼》坚决反对好莱坞“贴脸晃动剪辑”掩盖动作，主镜头始终保持**全身至膝上中全景**，让脚底滑步、重心下沉、警棍横扫、短刀贴腕全部完整装进画面。
- **工程映射**：
  1. L0 主镜默认**中全身景别**：相机距离区间从易贴脸的 `6.0~9.2m` 稳重扩展为 **`8.0m ~ 10.6m`**（绝不为了贴脸而压到 6m 内）；
  2. **标准电影中焦镜头**：主镜 FOV 锁定 **`40°`**（波动上限严控在 `39° ~ 42°`，等效全画幅 38mm~42mm 电影定焦头，零广角拉伸畸变、背景透视沉稳克制）；
  3. 机位高度稳控 **`Y = 1.75m ~ 2.05m`**（平视微低，水平仰角 `-1° ~ +3°`），既保机甲高大压迫感，又让脚底雨滴水洼踏步、整臂挥拳轨迹、头顶飞踢空间 100% 留白不裁切！

### 法则 3：克制平滑横移轨道（Locked Dolly Track）
- **电影原型**：摄影机架在低重心直线液压轨道上，**人物进退时轨道车顺滑横移，人物站定对拆时轨道车纹丝不动**——用镜头的“绝对冷静”反衬拳脚的“致命爆发力”。
- **工程映射**：
  1. **横移死区（Target Deadzone）**：取消 `lastAttacker` 左右乒乓偏置（`p1Weight` 恒为 `0.50`）；仅当双机几何中点 `(midX, midZ)` 偏离当前轨道焦点 `trackFocus` 超过 **`0.55m`** 时，轨道焦点才沿水平面平滑滑动（`targetLambda = 4.2`，水平速度上限 `<= 8.5 m/s`）；
  2. **垂直稳定**：忽略日常微步起伏，仅在 `maxAir > 0.6m`（真正凌空飞踢/下砸）时给 `target.y` 叠加极缓和的 `maxAir * 0.25` 抬升，**地面拳脚交锋期间 `camera.y` 几乎恒定如三脚架！**
  3. **零常驻漂移 / 零荷兰角**：永久删除 `gentleDriftPhase` 正弦摆动，**全流程 `roll = 0°`**（零歪斜！）——哪怕一丝倾斜都会放大运动眩晕感；
  4. **距变迟滞（Distance Hysteresis）**：彻底删除 `openingSpeed` 瞬时外推，仅基于低通滤波后的 `smoothedSepDist`（`lambda = 2.2`）平滑决定轨道距离，杜绝拉锯式溜溜球缩放！

### 法则 4：长短节奏反差（Long Steady Holds × Surgical Punctuation）
- **电影原型**：主镜头稳拍 **`2.5s ~ 5.0s`** 让观众沉浸在拳脚拆招的真实节奏里；只在真正扭转战局的高光节拍（反擒拿/破架/必杀重击）切入一记**干净、短促、有明确方向性的特写/反打（`0.55s ~ 0.90s`）**，打完这一拍**立刻平顺退回 180° 主轴中全身镜**，绝不连环切镜！
- **工程映射**：
  - 引入两大**硬性节奏门控**：
    1. `MIN_MASTER_HOLD_SEC = 2.8s`：回到 L0 主镜后至少稳拍 **2.8 秒**，才允许再次触发普通高光镜头（L1 弹反 / L2 角力）；
    2. `GLOBAL_CUT_COOLDOWN_SEC = 4.0s`：任意两次高光分镜之间的硬冷却至少 **4.0 秒**（L3 终极爆拳与 L4 KO 豁免，可随时打断）。
  - **高光镜头退出机制**：所有高光镜头结束后，禁止原地突变角度，必须在**同侧 180° 半平面内**以 `posLambda = 4.0`（约 `0.35s` 平滑归轨）自然滑回 L0 主轴，无跳跃、无晕感！

### 法则 5：极短单向冲击顿震（Directional Thud, NOT High-Freq Shake）
- **电影原型**：《杀破狼》中警棍砸在小臂、短刀划破铁管的痛感，来自 **“短促停顿（Hitstop）+ 沿受力方向极短一顿”**，绝不是把屏幕高频狂摇 0.4 秒！
- **工程映射**：重写 `computeShakeOffset()` 为 **单向阻尼冲击脉冲（Directional Impact Impulse）**：
  ```ts
  // 单次冲击：沿受力单位向量 impactDir 单向推出，经临界阻尼半周期在 65~110ms 内干脆刹停！
  // t ∈ [0, duration], u = t / duration
  const envelope = Math.sin(u * Math.PI) * Math.exp(-3.2 * u); // 单峰无震荡！
  offset = impactDir * (amplitude * envelope);
  ```
  - **严格量化上限表**（较现行削减 70%~85% 晃动能量！）：

| 战斗事件 | 现行致晕震屏 | 《杀破狼》单向冲击顿震规范 | 配套视觉打击感（替代抖屏） |
| :--- | :--- | :--- | :--- |
| 轻拳 / 格挡 | `0.10~0.16m / 0.12s` 多频狂抖 | **`0m`（零震屏！）** | 2~3 帧顿帧 + 橘金火星 + 重铁撞击音效 |
| 重拳 / 旋风踢 | `0.32m / 0.22s` + `3.5°` FOV 泵 | **`0.06m / 0.065s` 单向顿震**，FOV 泵 `<= 0.8°` | 5 帧顿帧 + 空气波环 + 地面溅水烟尘 |
| 撞墙 / 破盾 / 碎核 | `0.32~0.60m / 0.22~0.38s` 地震 | **`0.10m / 0.085s` 单向顿震** | 7~9 帧顿帧 + 飞散实体护甲碎片 + 轨道轻推 0.7m |
| 完美弹反 / 角力弹开 | `0.36~0.42m / 0.26~0.30s` | **`0.11m / 0.090s` 单向顿震** | 8 帧顿帧 + 短促锁主角单镜慢放 |
| 爆拳必杀命中 / KO | `0.55~0.85m / 0.38~0.65s` 强震 | **`0.14m / 0.110s` 单向顿震** | 11 帧顿帧 + 1 帧(33ms)高对比冲击帧 + 慢放 |

  - **防叠加铁律**：删除 `DirectorCamera.triggerEvent` 内的自动 `addShake`（统一由单一入口触发）；全局设置 **`SHAKE_MIN_INTERVAL_SEC = 0.18s`**，防止连击把单向顿震拼成连续抖动！

---

## 三、完整电影镜头表（Shot Grammar）

> **全局硬不变量（所有战斗镜头必须遵守）**：
> - `Roll === 0°`（全程水平不歪斜）；
> - 严守 `masterAxisAzimuth` 同侧半平面（**零 180° 越轴**）；
> - 除切镜第 1 帧外，**禁止再出现每帧 `hardCutThisFrame = true`**；所有镜头内部运动均走平滑阻尼 + 角速度限幅 `<= 22°/s`！

| 场景 / 节拍 | 优先级 | 机位相对主轴角度 & 高度 | 景别与距离 | FOV | 停留时长 | 冷却时间 | 切镜 / 缓动方式 | 防越轴 & 主角焦点规则 |
| :--- | :---: | :--- | :--- | :---: | :---: | :---: | :--- | :--- |
| **1. IDLE / 常规对拳**<br>*(L0 巷战主轴轨道)* | L0 | 严格垂直于 `masterAxisAzimuth`（偏角 `0°`），`Y = 1.85m`（随间距微调 `1.75~2.05m`） | **中全身双人侧拍**<br>`dist = 8.0 ~ 10.6m`（基于 `smoothedSepDist` 迟滞计算） | **`40.5°`**<br>*(恒定稳焦，取消冲刺泵动)* | **至少稳住 `2.8s ~ 5.0s`** | 常驻基石 | 平滑轨道横移（`posLambda = 3.8`, `targetLambda = 4.2`, 中点死区 `0.55m`） | **核心铁律**：`sepDist < 3.2m` 冻结轴角；`>= 3.2m` 且偏离 `> 24°` 才以 `<= 18°/s` 慢修，严禁 `+= PI` 翻面。 |
| **2. 突进换位**<br>*(Dash / Cross-over / 旋风踢)* | L0 | **不切镜！保持主轴轨道不动**，仅轨道横向平顺追随双机中点 | 维持 **`8.4 ~ 10.6m`** 全身安全画框（`fitDistance` 平滑包络） | `40.5°`（冲刺最多微扩至 **`41.8°`**，`lambda = 3.5`） | 随动作自然过渡 | 无 | 平滑横移 `posLambda = 4.8`，禁止猛拉急停 | 即使两人空中交错互换左右位置，**镜头稳住不甩 180°**，让观众像看《杀破狼》绕背一样清清楚楚看懂换位！ |
| **3. 重拳 / 破盾 / 50% 碎核**<br>*(Guard Crush / Core Shatter)* | L0 增强 | **不切镜、不压黑边！** 保持在主轴同侧 | 轨道向焦点顺滑微推 **`-0.8m`**（`~7.6m`），0.45s 后缓退回主距 | `40.5° → 38.5° → 40.5°`（缓推回正） | 推镜脉冲 `0.55s` | `1.5s` | 零硬切；纯轨道顺滑微推 + **`0.10m / 0.085s` 单向冲击顿震** | 100% 死守原主轴，受击方踉跄后退与破盾碎片全程在中全身画框内清晰可见。 |
| **4. 闪身反击 / 完美弹反**<br>*(Perfect Parry)* | L1 | 同侧向弹反主角偏斜 **`±18°`**（绝不越轴！），`Y = 1.70m` 略低平视 | **双人紧凑中景（偏锁弹反主角 60%）**<br>`dist = 6.6 ~ 7.4m`（保留双人半身至膝与格挡臂） | **`38.5°`** | 固定 **`0.72s`**（含 8 帧顿帧 + 0.25x 短慢放） | **`4.0s`**（全局切镜冷却，且需主镜已稳 `>= 2.8s`） | **无硬切！改为 `0.14s` 快速推轨（`posLambda = 11` → 稳停 `3.0`）**，结束后 `0.35s` 滑回主轴 | **主角明确**：焦点偏弹反者 `60%`，同侧 `±18°` 让弹反者面朝画框内侧挥出反击拳；严禁歪头 Roll 与闪屏！ |
| **5. 双拳角力**<br>*(Fist Clash, <= 2 次/局)* | L2 | **同侧正交侧拍（`0°`）**，`Y = 1.65m`（低重心对峙，**砍掉垂直俯拍与高频抖动**！） | **紧致对称双人中景**<br>`dist = 6.4 ~ 7.0m`，双拳死磕居中、双脚蹬地全入画 | **`37.5°`**（角力蓄力中极缓推至 `36.0°`） | 角力全程 `~1.05s`（推开后 `0.25s` 顺滑回主轴） | **`28s+`**（每局上限 `2` 次） | 第 1 帧可做轻推轨或同轴单切（`cutApplied` 仅 1 帧！），角力期间**零持续抖屏**，仅弹开瞬间给 `0.11m / 0.09s` 单向顿震 | 100% 同侧不翻面；如果确实保留至多 **1 次/局** 致敬抖音参考片的垂直俯拍角力，见第 4 节严格降级条款。 |
| **6. 0.40s 爆拳预兆**<br>*(ULT_TELEGRAPH)* | L2.5 *(预热)* | **死守当前 180° 主轴不切镜！** 轨道瞬间降速刹停进入“凝视态” | 轨道向**蓄能主角**缓慢微推 `-0.6m`，焦点权重 `0.50 → 0.62` 平滑滑向主角 | **`40.5° → 38.8°`** | **`0.40s`**（若被打断则 0.25s 平滑退回 L0） | 随必杀自然节拍 | **零硬切、零震屏、零黑边**——纯靠“突然静止的轨道 + 微缓推近 + 拳锋充能”制造《杀破狼》开战前 0.4s 的窒息压迫感！ | 完美衔接下一步蓄力特写，观众提前 0.4s 就知道“主角要出大招了”，绝不突兀！ |
| **7. 0.72s 爆拳蓄力与释放**<br>*(ult_startup → ult_active, 每人 ~1 次/局)* | L3 | **严格同侧 2 镜主角主视角（绝不强制 `side = 1` 越轴！）**：<br>• **Shot 1（`0.72s` 蓄力）**：同侧偏主角斜前 `28°`，`Y = 1.68m`<br>• **Shot 2（`1.35s` 释拳轰飞）**：同侧偏主角肩后 **`-22°` 侧后 3/4 主视角**，`Y = 1.85m` | • **Shot 1**：主角中近景全身/七分身 `dist = 5.4 ~ 6.2m`（头、蓄能重拳、压低脚步完整入画）<br>• **Shot 2**：主角肩后带入敌机中全景 `dist = 7.4 ~ 9.2m`（平滑跟拍出拳与轰飞） | • Shot 1: **`36.0°`**<br>• Shot 2: **`41.0°`**<br>*(配 2.35:1 黑边)* | `0.72s + 1.35s = 2.07s` | 每机 1 次/局（稀缺压轴） | **仅 Shot 1 第 1 帧 & Shot 2 第 1 帧各执行 1 次硬切**；镜内全程平滑轨道追踪（`posLambda = 4.5`，**绝不每帧 `hardCut`**！）；仅重拳命中瞬触发 `0.14m / 0.11s` 单向顿震 + 1 帧(33ms)冲击帧 | **绝对防越轴**：Shot 1 与 Shot 2 的 `side` 必须锁定为当前 `masterAxisAzimuth` 所在侧（绝不因双机谁先放而翻转 180°！）；若主角右手在远侧被躯干微遮，仅调偏角 `±8°` 绝不翻面。 |
| **8. KO 终结**<br>*(Knockout)* | L4 | 同侧低平视 **`±15°`**，`Y = 1.55m`（**严禁 150° 高速大环绕！** 仅做极缓慢 **`<= 14°/s`** 单向圆弧滑轨） | **中全身见证镜头**<br>`dist = 7.2 ~ 8.4m`，同时收进胜者收拳身姿与败者单膝跪倒全貌 | **`39.0°`**<br>*(2.35:1 黑边)* | **`2.1s`**（慢放见证轰然倒地） | 局末仅 1 次 | 第 1 帧可顺切至低平视，随后极平稳滑轨（`posLambda = 3.2`）；命中瞬 `0.14m / 0.11s` 单向顿震 + 1 帧(33ms)暗红冲击帧 | 死守原 180° 轴线，胜败双方左右位置与终结前一帧 100% 一致，极度稳重有悲壮大片余韵！ |
| **9. 标题 / 开场 / 结算**<br>*(Title / Intro / Result)* | 流程 | • **Title**：`Y = 1.95m`，极缓巡航 **`<= 3.5°/s`**（`dist = 9.8m`）<br>• **Intro (2.4s)**：Shot 1 (`1.05s`) 固定机位 `(0, 1.55, 13.0)` 仰望双机垂直落地 → Shot 2 (`1.35s`) 平滑推轨至 `(0, 1.85, 8.8)` **直接落死在 L0 `masterAxisAzimuth = 0` 上**<br>• **Result**：胜者偏左 1/3，`Y = 1.75m`，极慢弧移 **`<= 3.0°/s`**（绝不快速绕圈！） | Title `9.8m` / Intro `13m→8.8m` / Result 胜者全身居中偏左 | `40°` | Intro `2.4s` | 局首/局尾 | **Intro Shot 1 → Shot 2 用平滑阻尼接轨而非跳切**；落地仅给 `0.10m / 0.085s` 垂直 `-Y` 单向顿震 | 开场落地即建立整局的 `masterAxisAzimuth = 0`（P1 左、P2 右），零跳变直接开拳！ |

---

## 四、明确必须“砍掉”或“大幅降级”的旧镜头与旧代码清单

为了彻底治好“晃得头晕”，以下旧逻辑必须**果断动刀，绝不手软**：

| 序号 | 必须砍掉 / 降级的旧机制 | 精确源码位置 | 致晕危害 | 处理指令 |
| :---: | :--- | :--- | :--- | :--- |
| **1** | **分镜内每帧 `hardCutThisFrame = true`** | [DirectorCamera.ts#L479](file:///D:/work/owland/src/core/DirectorCamera.ts#L479) | 0ms 刚体绑定动态角色位置与跳高，背景每秒抽搐 60 次 | **彻底砍掉！** 仅切镜第 1 帧（`!shot.entered`）可硬切，后续全部走平滑轨道阻尼 |
| **2** | **近身 `sideAzimuth` 离心机跟随 + `+= Math.PI` 翻转** | [DirectorCamera.ts#L616-L625](file:///D:/work/owland/src/core/DirectorCamera.ts#L616-L625) | 近身拆招时背景疯狂自转 + 随时越轴颠倒左右 | **彻底砍掉！** 改为 180° 同侧死区（`±24°`）+ `<= 18°/s` 慢速轴线修正，近身 `< 3.2m` 冻结轴角 |
| **3** | **多频 58 rad/s 长时间地震震屏 + 双倍叠加触发** | [DirectorCamera.ts#L720-L741](file:///D:/work/owland/src/core/DirectorCamera.ts#L720-L741)<br>[DirectorCamera.ts#L228-L230](file:///D:/work/owland/src/core/DirectorCamera.ts#L228-L230)<br>[BattleEngine.ts#L1355, L1746, L2780](file:///D:/work/owland/src/core/BattleEngine.ts#L1355) | 轻击/格挡/角力全在抖，重击狂抖 0.3~0.65s 达 5° | **彻底重构！** 替换为 `0.065~0.11s` 单向临界阻尼冲击顿震；轻拳/格挡/角力过程**零震屏**；删掉 `triggerEvent` 重复 `addShake` |
| **4** | **`aerial_slam` 频繁高空/凌空强切镜** | [BattleEngine.ts#L2212-L2222](file:///D:/work/owland/src/core/BattleEngine.ts#L2212-L2222)<br>[DirectorCamera.ts#L471](file:///D:/work/owland/src/core/DirectorCamera.ts#L471) | 每 14s 就突然打断侧拍切 0.7s 凌空镜头再弹回，节奏稀碎且剧烈起伏 | **彻底砍掉切镜！** 凌空下砸直接在 L0 主轴中全身镜里完整拍完（仅靠平滑 `maxAir * 0.25` 微微仰跟 + 砸地瞬间 `0.10m / 0.085s` 垂直 `-Y` 单向顿震），像《杀破狼》里空中跃击一气呵成！ |
| **5** | **`gentleDriftPhase` 常驻正弦呼吸摆动** | [DirectorCamera.ts#L613-L614](file:///D:/work/owland/src/core/DirectorCamera.ts#L613-L614) | 无动机永动摆头，制造低频晕船感 | **彻底砍掉！** 静态对峙时镜头稳如三脚架 |
| **6** | **FOV 高频泵动（`triggerHitFovPunch` + 冲刺/滑行变焦）** | [DirectorCamera.ts#L210-L212, L650-L658](file:///D:/work/owland/src/core/DirectorCamera.ts#L210-L212)<br>[BattleEngine.ts#L1779](file:///D:/work/owland/src/core/BattleEngine.ts#L1779) | 视野不断忽大忽小，叠加抖屏瞬间头晕 | **降级/砍掉！** 删除轻/重拳 `3.5°` FOV 泵；常规 FOV 锁定 `40.5°`（冲刺波动 `<= 1.3°`） |
| **7** | **`openingSpeed` 弹性溜溜球距变 + `lastAttacker` 左右乒乓** | [DirectorCamera.ts#L599-L601, L631-L637](file:///D:/work/owland/src/core/DirectorCamera.ts#L599-L601) | 换手即抽动、击退即猛拉再猛收 | **彻底砍掉！** 焦点权重恒定 `0.50`（带 `0.55m` 水平死区），距离只认低通滤波后的 `smoothedSepDist` |
| **8** | **大招强制 `shot.side = 1` 越轴 & 浪人 `125°` 俯拍跳角** | [DirectorCamera.ts#L686-L688, L705](file:///D:/work/owland/src/core/DirectorCamera.ts#L686-L688) | 换人放大招必越轴翻面，左右颠倒 | **彻底砍掉！** 严格继承 `masterAxisAzimuth` 所在侧，Shot 1 (`+28°`) → Shot 2 (`-22°`) 全部在同侧安全角内完成 |
| **9** | **荷兰角倾斜（Dutch Roll）与 KO `150°` 高速环绕** | [balance.ts#L1467, L1483](file:///D:/work/owland/src/config/balance.ts#L1467) | 地平线倾斜与慢放狂转是最强眩晕诱因 | **砍掉 / 极度降级！** 全流程 `Roll === 0°`；KO 环绕角速度从 `62°/s` 降级为 **`<= 14°/s`** 缓慢沉重平移滑轨 |
| **10** | **高频垂直上帝俯拍（Top-Down Overhead）** | 历史 v4.0 俯拍逻辑 & `overheadCamCooldown` | 突然从水平 `0°` 仰角瞬切到 `90°` 垂直俯拍再弹回，视差落差最大、最易晕 | **降级为禁用或极端稀缺可选彩蛋（默认关闭；若保留致敬参考片，每局最多 1 次、仅限首次 `fist_clash`、且进入后镜头锁定不动绝不旋转，高度恒定 `14.5m` 居中包络双机，结束后平稳切回同侧主轴）** |

---

## 五、防眩晕硬性量化验收红线（供程序实现与 QA 验片）

工程落地后，必须通过以下 **8 条硬指标体检** 才准予放行：

1. **主镜角速度硬上限**：常规战斗（L0）相机水平公转角速度任何一帧不得超过 **`18°/s`**，近身 `< 3.2m` 对拳期间严格 **`0°/s`**；
2. **零越轴铁律**：整局从开场落地到 KO 结束，P1 与 P2 之间的 180° 轴线侧别（`masterAxisSide`）**0 次因切镜翻转**（仅允许角色自己在稳态镜头里自然走位交叉）；
3. **震屏红线**：单次冲击顿震时长 **`<= 0.11s`**、幅度 **`<= 0.14m`**、仅单向阻尼不来回震荡、两次震屏最小间隔 **`>= 0.18s`**；轻拳、格挡、角力僵持期间 **`0m`** 震屏；
4. **地平线零歪斜**：整局任意时刻 `|cameraRoll|` 恒为 **`0°`**；
5. **FOV 稳焦红线**：常规战斗 FOV 严控在 **`38.5° ~ 41.8°`** 内平滑变化，单帧突变 **`0°`**；
6. **主镜长镜头节奏**：L0 主镜每次切镜后至少稳定持续 **`>= 2.8s`**，全局非必杀/非 KO 切镜冷却 **`>= 4.0s`**；
7. **分镜平滑律**：禁止任何活跃分镜每帧执行 `hardCutThisFrame = true`，分镜内最大跟拍角速度 **`<= 22°/s`**；
8. **0.40s 爆拳预兆联动**：`ULT_TELEGRAPH` 期间镜头进入“凝视稳推”态，零抖动、零乱切，清晰交接给主角 2 镜爆拳演出。

> **导演一句话验收标准**：  
> 闭上耳朵默看 60 秒录像，**背景大楼应该像架在三脚架上的电影实拍一样稳重如铁，而前景黑白两台机甲的拳脚、格挡、飞踢、火花却快得惊心动魄**——做到这一点，就真正拿到了《杀破狼》巷战的灵魂！
