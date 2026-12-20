# 《AEGIS ZERO // 机甲决斗》美术与视效技术规范 (ART_SPEC)

> **版本**：v1.1（已全面吸收 Art Review 评审修订）  
> **角色**：美术总监 & 技术美术 (Art Director & Tech Artist)  
> **视觉北极星**：“画面尽可能酷炫”——独立精品级赛博高轨机甲格斗视觉体验，彻底杜绝塑料感、方块人与过曝糊白，打造 **冷暖对撞高对比剪影 + 精准线性 HDR 霓虹辉光 + 锐利金属清漆高光 + 凌厉刀光残影 + 沉浸科幻音画共振**。  
> **技术栈约束**：Three.js (`^0.187.0`)、TypeScript、零外部 CDN/贴图/模型/音频资源（100% 程序化硬表面几何体、Canvas PBR 纹理、自定义 GLSL Shader 与 Web Audio API 合成）。

---

## 1. 整体美术风格、光影美学与机甲角色规格

### 1.1 美术定调与三大视觉抓手
- **风格定位**：**Cyberpunk Orbital Heavy-Mecha（赛博高轨重工业机甲美学）**，融合《装甲核心 6 (Armored Core VI)》的冷峻倒角硬表面装甲、《高达 EXVS》的高速光翼与光束演出、以及高对比赛博霓虹光影。
- **三大视觉抓手**：
  1. **防融底强轮廓剪影（Silhouette First）**：即使在暗黑深空背景与高速闪避中，两台机甲通过枪灰/绯红主甲高光反射、相机相对轮廓背光、差异化羽翼/光环剪影，在 0.1 秒内清晰辨识。
  2. **真线性 HDR 选择性辉光（True Linear HDR Bloom）**：普通受光金属装甲在线性空间最高亮度严格压在 `< 1.05`（不触发泛光，棱角刻线锐利通透），仅光刃、核心、护盾、喷口、激光与受击火花通过 `emissiveIntensity: 2.5 ~ 5.5` 或 Shader 输出 `> 1.5` 线性 HDR 亮度，突破 `threshold (1.18)` 绽放耀眼霓虹辉光。
  3. **真实程序化赛博金属 IBL（Procedural Softbox + Neon PMREM）**：通过 `PMREMGenerator` 离屏渲染自定义赛博灯箱场景——包含 **大面积中亮柔光穹顶软箱（Softbox Dome，防止暗色装甲融底发死黑）** + **高亮冷青/暖橙/品红定向反射灯带**，赋予金属装甲平滑渐变与锐利扫光。

### 1.2 环境基调、防雾吞噬与相机相对布光系统
- **深空与雾效隔离规则**：
  - 穹顶天球渐变：天顶深空黑蓝 `#040712` -> 中层午夜靛紫 `#0D1230` -> 地平线轨环幽蓝 `#162B5C`。
  - **全局场景雾效**：`THREE.FogExp2(0x070B1A, 0.0042)`（范围控制在 `0.0035 ~ 0.005`），仅作用于竞技场舞台、外圈信标柱与机甲轻微空气透视。
  - **远景防雾吞噬红线**：天球 (`skyDome`)、巨型轨道星环 (`OrbitalRing`)、远景太空电梯及光柱 (`SpaceElevators`) 的材质 **一律强制设置 `fog: false`**，确保深空星环与巨构奇观在任何雾密度下都清晰震撼、不被雾吞噬。
- **舞台布光与相机相对轮廓背光（Camera-Relative Rim Rig）**：
  - 主平行光固定方向提供稳定可读的地面投影；**冷/暖双轮廓背光每帧根据当前主相机朝向（`camera.position` -> `orbitTarget`）动态计算左右后侧翼偏移位置**，保证相机绕轨、近景拉近或侧拍时，双机甲轮廓始终拥有锐利背光勾边。

| 光源类型 | 颜色 (Hex) | 强度 | 衰减 / 阴影配置 | 视觉职责 |
| :--- | :--- | :--- | :--- | :--- |
| **主平行光 (Key Light)** | `#DCEBFF` (冷冰白) | `1.65` (`1.5~1.8`) | `castShadow = true`，`2048x2048` `PCFSoftShadowMap`，正交视锥 `±30` (`near: 5, far: 95`)，`bias: -0.0004`, `normalBias: 0.03` | 雕刻机甲硬表面受光面，向舞台底层投射干净无条纹的实时阴影 |
| **冷色轮廓背光 (Cool Rim)** | `#00D4FF` (赛博青) | `1.60` (`1.3~1.8`) | 随相机左后侧 `45°` 动态跟随，不投阴影 | 强力勾勒机甲左侧暗面轮廓，彻底防止 Unit-02 融入暗底 |
| **暖色轮廓背光 (Warm Rim)** | `#FF5733` (烈焰橙红) | `1.45` (`1.3~1.8`) | 随相机右后侧 `45°` 动态跟随，不投阴影 | 与冷青背光形成高张力冷暖对撞边缘高光 |
| **半球环境补光 (Hemisphere)** | 天 `#2A467F` / 地 `#231438` | `0.68` | 无阴影 | 抬升金属暗部靛蓝/紫红环境色阶 |
| **动态特效点光源池 (VFX PointLights)** | 随事件动态染色 | `0 ~ 14` | 池容量 `4` 盏，强制 `decay: 2`，`distance: 14 ~ 22` | 刀光、开炮、弹反、爆炸瞬间局部照亮舞台 PBR 底层与金属装甲 |

### 1.3 机甲比例、防方块人硬几何标准与双机甲规格

#### 硬表面建模与 360° 电影特写无死角标准（彻底杜绝“方块人”与背面穿帮）
1. **标准英雄比例**：机甲总高 **`4.0 ~ 4.4` 世界单位（基准 `4.2m`）**，严格采用 **`7.5 ~ 8` 头身** 机甲修长比例（头部高约 `0.52`，肩宽约 `1.68`，腰部强收束约 `0.60`，下肢修长占总高约 `54%`）。
2. **禁止无倒角方块堆砌**：核心装甲板（胸甲、肩甲大袖、头盔面甲、裙甲、膝甲、小腿前护板、双翼羽片、太刀刀身）**强制使用带倒角（`bevelEnabled: true`, `bevelThickness: 0.02~0.04`, `bevelSize: 0.02~0.03`, `bevelSegments: 2`）的 `THREE.ExtrudeGeometry`** 配合多边形轮廓斜切叠片；关节轴、反应炉环、炮管散热肋与推进器喷口强制使用 **`THREE.LatheGeometry` / 多段细分 `CylinderGeometry`**。
3. **360° 电影级近距特写细节铁律**：因本作采用全自动战斗与 **全 360° 动态追踪 + 近距特写 + 环绕慢动作运镜**，机甲**背部、侧面与头肩细节须与正面同等精雕**（包括背部脊柱装甲段、双翼折叠液压枢轴、浮游光环机械磁力基座、小腿后侧散热喷口、头部侧耳感应鳍），确保特写推近至 `3.5m` 时依旧金属棱角犀利、毫无穿帮。
4. **倒角高光抓光**：每个倒角斜边都会在程序化 PMREM 柔光灯箱与相机相对背光下形成锐利细高光边线，呈现 AAA 工业精雕质感。

#### Unit-01：绯红女武神 (`CRIMSON VALKYRIE`)
> **视觉意象**：高机动突击型女武神，锐利前掠几何切面、清漆绯红配冷冽炽青光刃，凌厉高贵。

| 材质槽（每机独立实例化） | 主色 (Hex) | PBR 参数 (`M / R / Env`) | 发光色 & 线性 HDR 强度 | 视觉细节特征 |
| :--- | :--- | :--- | :--- | :--- |
| **主装甲 (Primary)** | `#E62E4D` 绯红 | `M: 0.70 / R: 0.28 / Env: 1.4` + Clearcoat `0.6` | 无 | 倒角斜切分层胸甲、尖锐前掠肩甲导流翼 |
| **内构骨架 (Frame)** | `#232B3A` 暗钛灰 | `M: 0.86 / R: 0.36 / Env: 1.25` | 无 | 暴露液压活塞、膝关节桁架、收束腰甲 |
| **次级白甲 (Accent)** | `#E8EEF5` 珍珠白 | `M: 0.42 / R: 0.25 / Env: 1.3` | 无 | 面甲、小腿前护板、肩部涂装折片 |
| **核心与光刃 (Core)** | `#00F0FF` 炽青 | Emissive PBR | `#00F0FF`, `emissiveIntensity: 3.2 ~ 4.8` | 胸口菱形反应炉、倒三角护目镜、右臂等离子光刃 |
| **推进器副发光 (Thruster)** | `#FF6A00` 焰橙 | Custom Flame Shader | 线性 HDR 输出 `2.2 ~ 4.2` | 双翼主喷口与肩部姿态喷口 |

- **剪影辨识点**：尖锐前掠 V 字天线头盔 + **6 片折叠双翼推进器羽翼** + 右臂双层能量**等离子光刃** + 左臂双导轨**电磁轨道炮**。

#### Unit-02：黑曜浪人 (`OBSIDIAN RONIN`)
> **视觉意象**：高质感枪灰黑曜赛博武士，宽肩叠甲威压剪影、大量哑光银散热件与钴蓝流光打破暗色沉闷，绝不融底。

| 材质槽（每机独立实例化） | 主色 (Hex) | PBR 参数 (`M / R / Env`) | 发光色 & 线性 HDR 强度 | 视觉细节特征 |
| :--- | :--- | :--- | :--- | :--- |
| **主装甲 (Primary)** | **`#22293B` 枪灰黑曜** | `M: 0.80 / R: 0.25 / Env: 1.75` + Clearcoat `0.7` | 无 | 提亮后的高反光枪灰黑曜，叠片式武士大袖肩甲与厚重裙甲 |
| **次级装甲 (Cobalt)** | `#2B4CFF` 钴蓝 | `M: 0.74 / R: 0.28 / Env: 1.55` | 无 | 前臂护甲、胫甲外侧、肩甲锁边、头盔顶冠 |
| **机械饰件 (Silver)** | `#8FA2C4` 哑光银（高占比） | `M: 0.88 / R: 0.30 / Env: 1.75` | 无 | 显著增大比例：胸口装甲肋骨、肩甲金属包边、三管散热环、膝盖与足部重甲饰板 |
| **核心与太刀 (Core)** | `#FF1E8E` 霓虹品红 | Emissive PBR | `#FF1E8E`, `emissiveIntensity: 3.4 ~ 5.0` | 贯穿式武士目镜缝、胸甲能量裂纹、宽幅光子太刀 |
| **浮游光环 (Halo)** | `#A855F7` 电光紫 | Emissive PBR / Shader | `#A855F7`, `emissiveIntensity: 2.8 ~ 4.2` | 背部悬浮能量环与 6 枚环绕光翼鳍片 |

- **剪影辨识点**：武士兜盔 + **亮银/品红新月角饰** + 背部**悬浮旋转光环与放射状光翼鳍片** + 右臂加长弧形**宽幅光子太刀** + 左臂**重型三管旋转脉冲炮**。

---

## 2. 渲染管线、兼容兜底与 PBR 材质隔离规范

### 2.1 WebGLRenderer 与三层级兼容兜底策略（Three.js `^0.187.0`）
主渲染器走 `EffectComposer` 离屏管线，因此默认关闭原生画布抗锯齿以避免浪费显存带宽：
```ts
const renderer = new THREE.WebGLRenderer({
  antialias: false,
  powerPreference: 'high-performance',
  stencil: false,
});
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.08;
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
```

#### 离屏 `WebGLRenderTarget` 三级探测与优雅降级
1. **Tier 1（首选：WebGL2 + HalfFloat HDR + 硬件 MSAA）**：检测 `renderer.capabilities.isWebGL2` 且 `gl.getExtension('EXT_color_buffer_half_float')` 可用时，创建 `type: THREE.HalfFloatType`、`samples: Math.min(4, renderer.capabilities.maxSamples)` 的离屏渲染目标。
2. **Tier 2（降级：无 HalfFloat 支持）**：若驱动不支持半浮点渲染缓冲，自动回退 `type: THREE.UnsignedByteType`，`samples: Math.min(4, renderer.capabilities.maxSamples)`，并将 `UnrealBloomPass.threshold` 自动下调至 `0.86`、`strength` 调整为 `0.58` 以保留辉光表现。
3. **Tier 3（保底：WebGL1 或 `maxSamples === 0`）**：创建单采样 `samples: 0` 渲染目标，保证全平台零黑屏、零 `INVALID_FRAMEBUFFER_OPERATION` 报错。

### 2.2 正确的后处理 Pass 顺序（HDR -> ToneMapping -> LDR）
```text
[Scene (Linear HDR)]
   │  WebGLRenderTarget (HalfFloatType, samples = min(4, maxSamples))
   ▼
[1. RenderPass] ──► 线性 HDR 渲染全部场景与发光体 (普通装甲 < 1.05，发光体 2.5 ~ 5.5)
   ▼
[2. UnrealBloomPass] ──► 在线性 HDR 空间仅提取亮度 > threshold (1.18) 的区域泛光
   ▼
[3. OutputPass] ──► 执行 ACESFilmicToneMapping + Linear->sRGB 色彩空间转换 (输出 LDR)
   ▼
[4. CustomVignetteChromaticPass] ──► 在 sRGB LDR 空间叠加柔和边缘暗角 + 重击/弹反/Overdrive 瞬间径向色散
```

#### Bloom 与曝光参数精确校准表
| 参数名 | 常规战斗基准 | Overdrive / 重击峰值 | 说明 |
| :--- | :--- | :--- | :--- |
| `toneMappingExposure` | `1.08` | `1.16` | 避免白色装甲与强反射面过曝 |
| `UnrealBloomPass.threshold` | **`1.18`** (`1.10 ~ 1.25`) | **`1.02`** (`>= 1.0`) | **防泛白核心门槛**：严格高于受光主甲峰值，只让真线性 HDR 发光体泛光 |
| `UnrealBloomPass.strength` | `0.68` | `1.02` | 饱满通透而不糊成一团 |
| `UnrealBloomPass.radius` | `0.52` | `0.68` | 柔和霓虹光晕半径 |

### 2.3 PBR 程序化微纹理与双机材质严格隔离
1. **全局只读纹理池 (`proceduralTextures.ts`)**：启动阶段仅离屏生成一次 512×512 纹理并缓存复用：
   - `armorPanelBumpMap`：工业分缝刻线、铆钉、散热格栅、警戒斜纹；
   - `brushedMetalRoughnessMap`：细拉丝金属粗糙度扰动图（范围映射 `0.22 ~ 0.36`）。
2. **双机甲材质严格独立实例化（防受击闪白串色）**：
   - `createMechaMaterialSet(unitId)` 为每台机甲**各自独立创建**全套材质对象（Primary, Frame, Accent, EmissiveCore, Shield 等），绝不让 Unit-01 与 Unit-02 共享同一个 `Material` 实例。
   - **受击闪白 (Hit Flash)**：仅修改受击机甲自身 `MaterialSet` 内的基础装甲 `emissive`（向 `#FFFFFF` 混合 `0.85` 持续 `70ms` 并指数衰减），另一台机甲完全不受影响。
   - **统一 HDR 驱动规范**：全部发光材质保持默认 `toneMapped: true`，纯靠提高线性空间 `emissiveIntensity (2.5 ~ 5.5)` 与 Shader 线性 RGB 输出（`> 1.5`）触发 Bloom，由 `OutputPass` 统一完成电影级 ACES 高光滚落。

---

## 3. 竞技场双层舞台与自定义 GLSL 着色器清单

全部着色器存放于 `src/art/shaders/`，零每帧重编译。

### 3.1 竞技场双层舞台结构（真实阴影 + 赛博能量网格）
为彻底解决纯 `ShaderMaterial` 地板无法接收阴影与动态光照的问题，舞台严格拆分为**上下双层**：
1. **底层：PBR 工业金属主舞台 (`y = 0.0`)**
   - 载体：高分段斜边圆柱平台（主半径 `R = 26.0`，外沿做机械斜坡倒角）。
   - 材质：`THREE.MeshStandardMaterial`（深蓝黑钛金属 `#0E1525`，`metalness: 0.82`, `roughness: 0.34`, `envMapIntensity: 1.25`，复用程序化装甲刻线凹凸图与拉丝粗糙度图，`receiveShadow = true`）。
   - 职责：真实接收主光投影（机甲脚下清晰影子）、4 盏特效点光源池照亮、PMREM 金属反射与场景雾效。
2. **上层：六边形科技全息能量叠加层 (`arenaFloorShader.ts`, `y = 0.012`)**
   - 材质：`THREE.ShaderMaterial`（`transparent: true`, `blending: THREE.AdditiveBlending`, `depthWrite: false`, `polygonOffset: true`, `polygonOffsetFactor: -1`, `polygonOffsetUnits: -1`, `renderOrder: 1`）。
   - Uniforms：`uTime`, `uArenaRadius (26.0)`, `uPrimaryColor`, `uDangerColor`, `uImpacts[6]` (`vec4(x, z, startTime, intensity)`), `uImpactColors[6]`, `uP1Pos`, `uP2Pos`, `uOverdriveIntensity`。
   - **GLSL 抗锯齿红线**：计算六边形网格线条宽度时，**`fwidth()` 仅作用于连续的世界坐标 `vWorldPos.xz` 或连续的六边形中心距离 SDF `hexDist`**，严禁直接对 `fract()` / `mod()` 的不连续跳变值调用 `fwidth()`，彻底消除网格接缝噪点线。
   - 视觉层次：双层蜂窝细/粗网格 + 中心三道旋转能量刻度环 + `R > 23.0` 边缘斜纹警戒流光带 + 双机甲脚底位置感应环 + **最多 6 路并发动态冲击波涟漪**（线性 HDR 输出峰值 `2.4`）。
3. **对称低矮全息屏障柱（2 根，`T = 60s` Overdrive 过载消散）**
   - **布局与尺度**：场内对称布置 **2 根低矮全息屏障柱**（低矮设计既提供战术掩体层次，又绝不遮挡 360° 电影镜头视线），由 **重工业倒角金属投影基座（PBR 实体，投射阴影）** + **上方半透明六边形全息能量柱身（复用能量屏障 Shader，低透明高菲涅尔边缘、`renderOrder: 5`）** 组成。
   - **受击与 `T = 60s` 过载消散演出**：弹丸/光束命中柱体时触发局部涟漪闪光；当战斗进入 `T = 60s` Overdrive 阶段时，柱身呈现高能过载闪烁（青蓝转炽橙/猩红）、通过 Shader `uDissolve (0.0 -> 1.0)` 自下而上扫描溶解并伴随 `ShardInstancedPool` 六边形晶体飞散与地面冲击波彻底消散，仅保留低平沉降基座，全面开放终局无遮挡高能对决舞台。

### 3.2 能量护盾球着色器 (`energyShieldShader.ts`)
- **几何载体**：`IcosahedronGeometry(2.15, 3)`。
- **渲染配置**：优先采用 **`side: THREE.FrontSide`**（防止双面叠绘导致球心混浊发白），`transparent: true`, `depthWrite: false`, `blending: THREE.AdditiveBlending`, `renderOrder: 12`。
- **关键算法**：
  - **锐利三向投影 (Sharp Triplanar)**：使用局部空间法线 `vec3 w = pow(abs(vLocalNormal), vec3(8.0)); w /= (w.x + w.y + w.z);` 混合三轴蜂窝纹理，消除 45° 交界处纹理模糊重影。
  - **边缘菲涅尔发光**：基于视图空间法线 `pow(1.0 - max(dot(N_view, V_view), 0.0), 2.8)`，球心清澈透亮露出机甲姿态，球缘锐利高亮。
  - **交互响应**：全息扫描线 + 受击点 `uHitPoint` 球面扩散波纹 + `uShieldIntegrity < 0.3` 橙红高频闪烁告警 + **`uParryFlash` 完美弹反炽金线性 HDR (`vec3(4.5, 3.2, 0.8)`) 爆闪**。

### 3.3 激光束 / 蓄力轨炮着色器 (`beamShader.ts`)
- **组合结构**：双层嵌套开放圆柱（内白芯 `r = 0.13` + 外电离鞘 `r = 0.35`）+ **首端炮口高亮能量球核 (`r = 0.42`)** + **末端命中熔融爆点球核 (`r = 0.55`)**，消除光束切面截断感。
- **渲染配置**：`transparent: true`, `depthWrite: false`, `blending: THREE.AdditiveBlending`, `renderOrder: 15`。
- **关键算法**：
  - 柱面边缘软化强制采用 **视图空间法线衰减** `pow(abs(dot(normalize(vViewNormal), normalize(vViewPosition))), 1.6)`，确保相机无论平视还是俯视，圆柱两侧均柔和过渡无硬边。
  - 双层轴向高速滚动 FBM 噪声驱动电离湍流，核心线性 HDR 亮度达 `4.0 ~ 5.5` 触发夺目 Bloom。

### 3.4 推进器等离子尾焰着色器 (`thrusterFlameShader.ts`)
- **几何与锚定规范**：自定义流线型圆锥壳体，**局部坐标原点 `y = 0` 严格锁死在推进器喷口根部**，顶点着色器沿喷射方向单向拉伸（`localPos.y *= mix(0.35, 2.2, uThrust)`），杜绝冲刺加速时尾焰从喷口脱落漂移。
- **防误剔除配置**：强制设置 **`mesh.frustumCulled = false`**，配合 `transparent: true`, `depthWrite: false`, `blending: THREE.AdditiveBlending`, `renderOrder: 10`。
- **片元视觉**：喷口炽白根部 + 等距动态 **马赫震荡环 (Mach Diamonds)** + 尾部噪声撕裂渐隐。

### 3.5 深空穹顶与远景奇观 (`skyDomeShader.ts` + `OrbitalBackdrop.ts`)
- **天球配置**：`BackSide` 大球体，`depthWrite: false`, `depthTest: true`, `fog: false`, `renderOrder: -100`。
- **星点防闪烁**：基于球面方向向量计算栅格星点时，结合角像素足迹 `float pixelFootprint = fwidth(dir) * scale` 自适应平滑星点半径与亮度，彻底消除镜头慢转时的星点高频闪烁锯齿。
- **远景奇观（全部 `fog: false` + 实例化合批）**：
  1. **巨型倾斜轨道星环**：半径 `175` 的发光光带 + `InstancedMesh` 拼装的 48 段巨型工业金属星环桁架缓慢自转；
  2. **远景太空电梯阵列**：6 座高耸入深空的赛博工业塔轮廓（`InstancedMesh`），塔顶配警示信标与直冲天顶的垂直能量光柱；
  3. **竞技场外围悬浮方尖碑**：`R = 33` 外圈 8 根缓慢上下浮动的能量晶体柱（`InstancedMesh`）。

### 3.6 透明 / 半透明物体 `renderOrder` 层级规范表
严格控制透明绘制次序，杜绝护盾遮挡光束、刀光穿帮或残影深度排序混乱：

| `renderOrder` | 渲染对象 | `depthWrite` | 混合模式 |
| :---: | :--- | :---: | :--- |
| **`-100`** | 深空星云天球 (`SkyDome`) | `false` | Normal |
| **`-90`** | 远景轨道星环光带、太空电梯垂直光柱 | `false` | Additive |
| **`1`** | 竞技场六边形科技全息地板上层 (`ArenaFloorOverlay`) | `false` | Additive |
| **`4`** | 地面 3D 扩散冲击波圆环 (`ShockwavePool`) | `false` | Additive |
| **`5`** | 2 根对称低矮全息屏障柱能量柱身 (`HoloPillar`) | `false` | Additive |
| **`6`** | 冲刺全息剪影残影分身 (`AfterimagePool`) | `false` | Additive |
| **`8`** | 碎片与爆炸烟火粒子 (`ShardPool`, `BlastPool`) | `false` | Normal / Additive |
| **`10`** | 推进器等离子尾焰 (`ThrusterFlame`) | `false` | Additive |
| **`12`** | 机甲能量护盾球 (`EnergyShield`) | `false` | Additive |
| **`14`** | 刀光新月拖尾 (`SlashTrail`)、等离子弹丸与尾迹 | `false` | Additive |
| **`15`** | 激光蓄力光圈、双层激光束与首尾能量球核 (`BeamSystem`) | `false` | Additive |
| **`18`** | 高亮拉伸火星丝粒子 (`SparkPool`) | `false` | Additive |
| **`20`** | 完美弹反全屏瞬态光晕 / KO 核心白爆球 | `false` | Additive |

---

## 4. 程序化骨骼动画、DrawCall 控量与专精 VFX 对象池

### 4.1 机甲层级骨骼树与刚体几何合并 (`MechaRig` + `MechaFactory`)
```text
root (世界坐标 XZ、朝向 yaw、受击微震)
 └── pelvis (浮空高度 Y、前倾 pitch、侧滚 roll、下蹲/倒地)
      ├── torso (腰扭转 twist、呼吸起伏、挥砍发力)
      │    ├── head (目标锁定 lookAt 微跟踪)
      │    ├── backpack (双翼羽翼展开 / 浮游光环自转 + 喷口锚点)
      │    ├── rightShoulder -> rightUpperArm -> rightForearm -> rightWeapon (刀尖/刀根采样点)
      │    └── leftShoulder  -> leftUpperArm  -> leftForearm  -> leftWeapon  (炮口 muzzle 采样点)
      ├── leftHip  -> leftThigh  -> leftShin  -> leftFoot
      └── rightHip -> rightThigh -> rightShin -> rightFoot
```
- **DrawCall 合批铁律 (`mergeGeometries`)**：
  - 在 `MechaFactory` 拼装每个刚体骨骼节点（如 `torso`, `head`, `rightForearm`, `leftShin` 等）时，将同一骨骼内属于同一材质槽的数十个倒角/管线/铆钉子几何体通过 `BufferGeometryUtils.mergeGeometries` 合并为单个 `BufferGeometry`。
  - **单台机甲 DrawCall 控制在 `~18 - 22`**（双机合计 `~40`）。
  - **阴影开销控制**：仅大型核心主甲/四肢外甲网格开启 `castShadow = true`；所有发光槽、光刃、护盾、喷焰、微细饰件一律 `castShadow = false`。

### 4.2 程序化战斗动画状态表
通过平滑阻尼插值（`damp`）与动作曲线驱动骨骼，响应战斗状态机：
- **`idle`**：浮空正弦呼吸 (`±0.14m`)，双膝微曲悬浮姿态，羽翼/光环低速舒展。
- **`move`**：按速度矢量施加前倾（最大 `18°`）与横移侧滚（`±16°`），双腿惯性后曳。
- **`dash`**：剧烈前倾 `36°`，羽翼后掠 / 光环加速，喷口爆燃，每 `45ms` 释放全息残影。
- **`melee_1 / 2 / 3`**：三连挥砍（斜劈 -> 反撩上挑 -> 跃起旋转重劈），实时驱动刀光 Ribbon 弧带，第 3 段砸地触发地面冲击波。
- **`shoot` / `laser_charge` / `laser_fire`**：左臂举炮瞄准 + 弹簧阻尼后坐力；激光蓄力全身高频微震 + 炮口收敛光环。
- **`guard` / `perfect_parry`**：左臂护前下沉，展开护盾；完美弹反触发金色高光爆闪与 3D 震荡环。
- **`stagger` / `guard_break`**：躯干后仰失衡颤抖，护盾碎裂六边形晶体飞溅 + 电火花。
- **`overdrive`**：羽翼/光环满载展开，发光核心 HDR 强度 `+40%`。
- **`ko`**：后仰抛飞砸地 + 3 阶段连环爆炸火球 + 碎片四射 + 核心灯光闪烁熄灭。

- **360° 慢动作电影运镜时间解耦规则**：全部机甲骨骼插值、刀光采样、粒子运动、护盾涟漪与冲击波均消费游戏传入的逻辑缩放步长 **`scaledDt`**（慢动作期间可低至 `0.15x ~ 0.25x`），而 **相机相对轮廓背光位置更新** 始终按当前真实相机矩阵逐帧实时对齐，从而在完美弹反、重击交锋或 KO 触发 360° 环绕慢动作（Bullet-Time）时，呈现出火星凝滞悬空、刀光新月凝固、金属高光随环绕镜头流转的顶级电影镜头质感！

### 4.3 专精 VFX 对象池与全场景 DrawCall 预算表
热循环 `update(dt)` 严格 **零临时对象分配**，全部采用预分配缓冲与实例化：

| VFX / 场景模块 | 实现方案 | 池容量 | DrawCall | 核心视觉特性 |
| :--- | :--- | :---: | :---: | :--- |
| **双机甲主体 + 武器** | 按骨骼与材质 `mergeGeometries` | 2 台 | `~40` | 360° 无死角倒角硬表面 + 独立材质防串色 |
| **竞技场双层舞台 + 边缘灯柱 + 2 屏障柱** | 底层 PBR + 上层 Shader + 灯柱 `InstancedMesh` + 2 屏障柱 | 1 舞台 + 24 灯柱 + 2 柱 | `7` | 真实阴影 + 6路冲击波 + T=60s 全息柱过载溶解 |
| **深空天球 + 星环 + 太空电梯 + 方尖碑** | 天球 + `InstancedMesh` 批处理 (`fog: false`) | 48 星环段 / 6 塔 / 8 柱 | `6` | 震撼高轨奇观，永不被雾吞噬 |
| **刀光新月弧带 (`SlashTrail`)** | 双机动态顶点缓冲 Ribbon Mesh | 2 × 24 段 | `2` | 炽白锋刃 + 霓虹渐变新月拖尾 |
| **冲刺全息残影 (`AfterimagePool`)** | `InstancedMesh` 剪影代理 + `aAlpha` 渐隐 | `16` 实例 | `1` | 冲刺定格全息青/品红轮廓渐隐 |
| **等离子弹丸 (`ProjectilePool`)** | `InstancedMesh` 拉伸发光核 + `aColor/aAlpha` | `48` 枚 | `1` | 极速高速连射零卡顿 |
| **激光束与蓄力光圈 (`BeamSystem`)** | 预分配双层圆柱 + 首尾球核 + 旋转光圈 | `4` 组 | `4` | 预警细线 -> 爆发粗光束 -> 熔融爆点 |
| **火星丝粒子 (`SparkInstancedPool`)** | 专精 `InstancedMesh` + 逐实例 `aAlpha` 属性 | **`512` 粒子** | `1` | 沿速度向量拉长成锋利金属火星丝 |
| **六边形碎片 (`ShardInstancedPool`)** | 专精 `InstancedMesh` + 逐实例 `aAlpha` 属性 | **`192` 粒子** | `1` | 破盾/重击飞溅自旋六边形晶体碎片 |
| **爆炸火球 (`BlastInstancedPool`)** | 专精 `InstancedMesh` + 逐实例 `aAlpha` 属性 | **`96` 粒子** | `1` | 多阶段膨胀爆心与发光冲击烟团 |
| **3D 冲击波环 + 护盾球** | 预分配圆环池 (`InstancedMesh`) + 双护盾球 | 12 环 + 2 盾 | `3` | 空中与地面双重冲击波 |
| **全场景峰值合计** | — | — | **`~66` (< 90 红线)** | 极高帧率余量，稳跑 60 FPS |

---

## 5. Web Audio 程序化科幻音效与健壮动态配乐方案

位于 `src/art/audio/AudioEngine.ts`，纯原生 **Web Audio API**，零外部音频文件，具备专业级实时音频稳定性防护。

### 5.1 干净不爆音的母带总线架构
```text
[单音色 SFX Voices (各自独立可选轻量 WaveShaper)] ──► sfxGain ──┐
                                                                   ├──► DynamicsCompressor (软限幅防削波) ──► masterGain ──► destination
[BGM 合成器音轨] ──► bgmFilter ──► bgmGain ────────────────────────┘
                       └─► 共享程序化立体声卷积混响 (ConvolverNode, 1.1s IR)
```
- **防互调失真铁律**：严禁在全局总 `sfxGain` 上挂载 `WaveShaperNode`（多音效重叠时非线性失真会引发严重互调炸麦）；仅在需要粗粝过载质感的**单音色内部**（`laser_fire`, `melee_hit`, `ko_explosion`）使用独立轻度 `WaveShaper`。

### 5.2 实时健壮性四大保护机制
1. **预生成噪声池**：`AudioContext` 初始化时一次性生成 2 秒 **白噪声 `AudioBuffer`** 与 **粉红噪声 `AudioBuffer`** 并全局复用，战斗中任何喷射、爆炸、护盾破片音效均直接创建轻量 `AudioBufferSourceNode` 读取随机偏移，零实时数组分配。
2. **同类事件节流去抖 (Event Throttling)**：维护 `lastPlayedTimeMap`，对高频事件（`melee_hit`, `shoot_railgun`, `shield_block`, `dash_boost` 等）施加 **`40 ~ 60ms` 最小触发间隔**，避免连击/多段判定同帧叠加冲破响度上限。
3. **声部并发上限 (Voice Stealing / Limiting)**：全局维护活跃 SFX 声部计数，硬上限设为 **`14` 并发声部（范围 `12 ~ 16`）**；超限时优先静默回收最早触发的非关键音效，保障 `perfect_parry`、`guard_break`、`ko_explosion` 等高优先级核心反馈永远清晰不丢音。
4. **切页时钟保护 (`visibilitychange`)**：
   - 页面切入后台 (`document.hidden === true`)：立即调用 `audioCtx.suspend()` 并停止 BGM Lookahead 定时器；
   - 页面切回前台 (`document.hidden === false`)：调用 `audioCtx.resume()`，**将调度器指针 `nextNoteTime` 重置为 `audioCtx.currentTime + 0.06`**，彻底杜绝切页返回瞬间爆发几十个积压音符！

### 5.3 科幻战斗音效合成表 (Procedural SFX)
| 事件名 | 节流 | 优先级 | 合成设计 |
| :--- | :---: | :---: | :--- |
| `melee_swing` | 50ms | 中 | 锯齿+三角快速扫频 (`680Hz -> 140Hz`) + 预生成白噪带通扫频 |
| `melee_hit` | 45ms | 高 | 金属 FM 瞬态 + Sub 低频重击 (`120Hz -> 38Hz`) + 单音色轻过载 |
| `shoot_railgun` | 50ms | 中 | 电磁高频尖啸 (`2600Hz -> 420Hz`) + 紧实脉冲底频 |
| `laser_charge` | 60ms | 高 | 双失谐锯齿持续上行滑音 + LFO 加速震颤 |
| `laser_fire` | 60ms | 高 | 过载锯齿和弦（单音色 WaveShaper）+ `55Hz` 轰鸣 Sub + 预生成粉红噪嘶鸣 |
| `dash_boost` | 55ms | 中 | 高通预生成粉红噪声瞬间喷射 + 点火瞬态 |
| `shield_block` | 45ms | 高 | 共鸣双带通脉冲 (`920Hz / 1380Hz`) + 力场颤音 |
| `perfect_parry` | 40ms | **最高** | 清冽五度金属钟鸣 (`1046 / 1568 / 2093Hz` 送入立体声混响) + 瞬态低音反吸 |
| `guard_break` | 60ms | **最高** | 高频晶体粒状噪声集群 + 失电下行滑音 (`420Hz -> 65Hz`) |
| `overdrive` | 60ms | **最高** | 能量上升和弦扫频 + 涡轮超频轰鸣 |
| `ko_explosion` | 60ms | **最高** | 三阶段 Sub 爆震 (`90Hz -> 24Hz`) + 单音色过载滚雷噪 + 金属残骸尾音 |

### 5.4 动态赛博电子配乐引擎 (小节边界无痕变速升调)
- **高精度前瞻调度器**：`25ms` 周期检查，提前 `100ms` 精准排程 16 分音符步进。
- **编曲轨道**：重击 Kick、工业 Snare/Clap、切分 Hi-Hat、16 分滚动锯齿贝斯（24dB 低通共振包络）、乒乓延迟 Arp Lead、暗黑双锯齿 Pad。
- **小节边界无痕切换机制（绝不中途跑拍）**：
  - 战斗状态传入目标情绪级别 `targetStage: 'normal' | 'intense' | 'overdrive' | 'ko'`，仅写入待生效队列 `pendingStage`；
  - 调度器严格在 **每个 4/4 小节首拍（`stepIndex % 16 === 0`）** 检测 `pendingStage !== currentStage` 并一次性切换速度与调性：
    - `normal`：**`132 BPM`，D Minor**（紧凑沉稳的赛博决斗律动）；
    - `intense`（任一方血量 < 50%）：**`136 BPM`，D Minor**，解锁高频 16 分 Hi-Hat 与第二层副旋律 Lead；
    - `overdrive`（Overdrive 激活或任一方血量 < 30%）：**无缝提速至 `150 BPM` 并全轨升调 +2 半音（D Minor → E Minor）**，打开滤波截止频率，拉满终局决战爆发力；
    - `ko`：停止鼓组与贝斯，平滑低通衰减保留太空 Pad 尾韵。

---

## 6. `src/art/` 模块边界与验收红线

待主程落盘 `src/types/game.ts` 后，按以下结构实现（全部模块面向共享接口解耦）：

```text
src/art/
├── index.ts                      # ArtDirectorFacade 统一入口 (init / resize / syncState / triggerEvent / render / dispose)
├── scene/
│   ├── RenderPipeline.ts         # WebGL2/HalfFloat/MSAA 三级兜底 + Render -> Bloom -> Output -> VignetteChromatic
│   ├── CyberEnvironment.ts       # 程序化 Softbox+Neon PMREM + 主光投影 + Camera-Relative Rim Rig + 点光源池
│   ├── ArenaStage.ts             # 双层竞技场（底层 PBR 接阴影 + 上层 6路冲击波 GLSL）+ InstancedMesh 边缘灯柱
│   └── OrbitalBackdrop.ts        # 深空天球 + InstancedMesh 轨道星环/太空电梯/外围方尖碑 (全 fog: false)
├── shaders/
│   ├── arenaFloorShader.ts       # 连续坐标 fwidth 抗锯齿六边形网格 + 6路冲击波 GLSL
│   ├── energyShieldShader.ts     # FrontSide + pow(abs(N), 8.0) Triplanar 蜂窝护盾 + 金色弹反 GLSL
│   ├── beamShader.ts             # 视图空间法线衰减电离光束 GLSL + 首尾球核
│   ├── thrusterFlameShader.ts    # 原点锁喷口马赫环尾焰 GLSL (frustumCulled = false)
│   └── skyDomeShader.ts          # 深空星云 + 抗闪烁星芒 GLSL (renderOrder = -100, fog = false)
├── materials/
│   ├── proceduralTextures.ts     # 512x512 装甲刻线凹凸图 & 拉丝粗糙度图缓存
│   └── mechaPalette.ts           # Unit-01 & Unit-02 独立实例化材质工厂 + 互不串色 Hit Flash 控制
├── mecha/
│   ├── MechaRig.ts               # 骨骼层级与刀尖/刀根/炮口/喷口世界坐标采样
│   ├── MechaFactory.ts           # 7.5~8头身倒角 Extrude/Lathe 高精度机甲拼装 + 按骨骼 mergeGeometries
│   └── MechaAnimator.ts          # 全战斗状态平滑阻尼骨骼动画状态机
├── vfx/
│   ├── SlashTrail.ts             # 刀光新月动态 Ribbon 拖尾
│   ├── AfterimagePool.ts         # InstancedMesh 冲刺全息残影池
│   ├── ParticlePools.ts          # 三专精 InstancedMesh 粒子池 (Spark 512 / Shard 192 / Blast 96 + 逐实例 aAlpha)
│   ├── BeamAndProjectilePool.ts  # 激光束/蓄力光圈 + InstancedMesh 弹丸池 + 冲击波环池
│   └── VfxManager.ts             # 战斗事件分发器（同步驱动粒子、刀光、地板冲击波、动态点光、色散脉冲）
└── audio/
    └── AudioEngine.ts            # 预生成噪声池 + 节流 + 14声部上限 + visibilitychange 保护 + 小节边界升调 BGM
```

### 最终验收红线
1. **无泛白不融底**：Bloom 阈值 `1.18`，普通受光装甲棱角锐利；Unit-02 枪灰黑曜在柔光 PMREM 与相机相对背光下立体夺目。
2. **真阴影真纵深**：舞台底层接收无条纹硬朗机甲阴影与点光照亮；深空星环与太空电梯 `fog: false` 宏伟清晰。
3. **稳 60 FPS 低 DrawCall**：全场景峰值 DrawCall `< 90`（预计 `~66`），热循环零 GC 分配。
4. **音频绝对稳健**：零爆音、零切页积压连发、Overdrive 升调精准落于小节首拍。
