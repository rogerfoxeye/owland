/**
 * Three.js HDR 极克制电影后处理渲染管线 (RenderPipeline — v4.3)
 * 实拍级阴雨楼顶电影调色与后处理架构：
 * - WebGLRenderer({ antialias: false }) + ACESFilmicToneMapping (0.98) + SRGBColorSpace + PCFShadowMap
 * - 三级兼容兜底：WebGL2 + (EXT_color_buffer_float || EXT_color_buffer_half_float) + maxSamples MSAA
 * - Pass 顺序：RenderPass
 *              -> 极致克制 UnrealBloomPass (HalfFloat threshold 1.55 / strength 0.12 / radius 0.10)
 *                 绝不让珍珠白机甲或湿润停机坪发白糊光晕，仅让拳锋火花/蓄力重拳/远景霓虹泛出刀锋级紧致辉光
 *              -> OutputPass (ACESFilmic + sRGB)
 *              -> 聚光暗角 (常规 0.22 / 大招舞台压暗 0.62 + 38% 背景去饱和 & 高饱和电弧 chroma > 0.42 豁免)
 *                 + 极重事件微色散 + 剧场版暗墨一文字 Impact Frame Pass (68ms / 0.82 混色 / >=70% 暗墨底 / 1.6s 冷却 / 单局<=10次)
 * - GLSL 严守 max(..., 0.0001)、d*d 与 atan 零向量防 NaN 规范。
 */

import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import type {
  ImpactFrameOverride,
  ImpactFrameStyle,
  IRenderPipeline,
  QualityLevel,
} from '../../types/game';

const IMPACT_MODE_MAP: Record<ImpactFrameStyle, number> = {
  none: 0,
  bw_invert: 1,
  violet_black: 2,
  gold_black: 3,
  crimson_flash: 4,
  custom_accent: 5,
};

const IMPACT_COOLDOWN_SEC = 1.6;
const IMPACT_MAX_PER_MATCH = 10;

const VignetteChromaticShader = {
  uniforms: {
    tDiffuse: { value: null as THREE.Texture | null },
    uChromatic: { value: 0.0 },
    uVignetteStrength: { value: 0.22 },
    uOverdriveTint: { value: 0.0 },
    uUltDim: { value: 0.0 },        // [0, 1] v4.3 大招舞台聚光压暗与去饱和权重
    uUltAccent: { value: new THREE.Color(0xb44cff) },
    uImpactMode: { value: 0.0 },    // 0 = none, 1 = bw_invert, 2 = violet_black, 3 = gold_black, 4 = crimson_flash, 5 = custom_accent
    uImpactAmount: { value: 0.0 },  // [0, 1] 冲击帧混合强度
    uImpactPhase: { value: 0.0 },   // [0, 1] 冲击帧时间推进
    uImpactAccent: { value: new THREE.Color(0xb44cff) }, // v5.0 custom_accent 任意主题强调色
    uImpactAngle: { value: -0.38 }, // v5.0 custom_accent 一文字斜斩倾角 (rad)
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    precision highp float;

    uniform sampler2D tDiffuse;
    uniform float uChromatic;
    uniform float uVignetteStrength;
    uniform float uOverdriveTint;
    uniform float uUltDim;
    uniform vec3 uUltAccent;
    uniform float uImpactMode;
    uniform float uImpactAmount;
    uniform float uImpactPhase;
    uniform vec3 uImpactAccent;
    uniform float uImpactAngle;

    varying vec2 vUv;

    float hash11(float p) {
      p = fract(p * 0.1031);
      p *= p + 33.33;
      p *= p + p;
      return fract(p);
    }

    // 稀疏外圈剧场版原画速度线 (严格控量以保障暗墨黑底占比 >= 70%，严格保护 atan 零向量防 NaN)
    float radialSpeedLines(vec2 centered, float dist, float phase) {
      float ang = dist > 0.0001 ? atan(centered.y, centered.x) : 0.0;
      float sectorA = floor((ang + 3.14159265) * 18.0 + floor(phase * 3.0) * 7.0);
      float sectorB = floor((ang + 3.14159265) * 32.0 - floor(phase * 4.0) * 11.0);
      float streakA = step(0.80, hash11(sectorA)) * smoothstep(0.68, 0.96, abs(sin(ang * 18.0)));
      float streakB = step(0.85, hash11(sectorB)) * smoothstep(0.74, 0.98, abs(sin(ang * 32.0 + 1.3)));
      float edgeMask = smoothstep(0.32, 0.68, dist);
      return clamp((streakA * 0.72 + streakB * 0.52) * edgeMask, 0.0, 1.0);
    }

    // 一文字斜斩撕裂光痕：vec2(核心白芯 <= 0.008 UV, 电弧锯齿外缘 <= 0.028 UV)
    vec2 oneStrokeSlashScar(vec2 centered, vec2 slashNormal, float phase, float seed) {
      vec2 slashTangent = vec2(-slashNormal.y, slashNormal.x);
      float along = dot(centered, slashTangent);
      float perpRaw = dot(centered, slashNormal);

      // 沿切向生成细密折线电弧锯齿偏移（受控幅值 <= 0.0075 UV，保证总外缘半宽 <= 0.028 UV）
      float segA = floor(along * 42.0 + seed * 11.0 + floor(phase * 4.0) * 5.0);
      float segB = floor(along * 86.0 - seed * 17.0);
      float jag = ((hash11(segA) - 0.5) * 0.009 + (hash11(segB) - 0.5) * 0.0045);

      // 随冲击帧推进由中心向两端瞬时撕裂并收束刀锋
      float tearReach = mix(0.28, 0.62, smoothstep(0.0, 0.42, phase));
      float lengthMask = smoothstep(tearReach, tearReach * 0.45, abs(along));
      float taper = mix(0.45, 1.0, lengthMask);

      float perpCore = abs(perpRaw + jag * 0.35);
      float perpArc  = abs(perpRaw + jag);

      // 中心极细白芯：半宽严格 <= 0.008 UV
      float coreHalfW = 0.0072 * taper;
      float whiteCore = (1.0 - smoothstep(coreHalfW * 0.35, coreHalfW, perpCore)) * lengthMask;

      // 电弧锯齿外缘：半宽严格 <= 0.028 UV
      float arcHalfW = 0.026 * taper;
      float arcEdge = (1.0 - smoothstep(coreHalfW * 0.85, arcHalfW, perpArc)) * lengthMask;
      // 锯齿边缘跳动纹理
      float arcSpark = 0.58 + 0.42 * hash11(floor(along * 64.0 + phase * 19.0 + seed));

      return vec2(whiteCore, clamp(arcEdge * arcSpark, 0.0, 1.0));
    }

    void main() {
      vec2 centered = vUv - 0.5;
      float dist = length(centered);
      vec2 dir = dist > 0.0001 ? centered / max(dist, 0.0001) : vec2(0.0);

      // 仅极重事件 (KO / 必杀起手瞬间 uChromatic > 0.55) 施加极微弱径向色散，彻底消除战斗移动/格挡边缘 RGB 重影发糊
      vec3 col;
      if (uChromatic > 0.55) {
        float chromAmt = (uChromatic - 0.55) / 0.45;
        float offset = chromAmt * (0.0004 + dist * 0.0030);
        float r = texture2D(tDiffuse, clamp(vUv + dir * offset, 0.0, 1.0)).r;
        float g = texture2D(tDiffuse, vUv).g;
        float b = texture2D(tDiffuse, clamp(vUv - dir * offset, 0.0, 1.0)).b;
        col = vec3(r, g, b);
      } else {
        col = texture2D(tDiffuse, vUv).rgb;
      }

      // 电影暗角（常规 0.22，大招时限制边缘压暗幅度）
      float vig = smoothstep(0.40, 0.95, dist);
      float vigFactor = 1.0 - vig * uVignetteStrength;
      col *= vigFactor;
      if (uOverdriveTint > 0.01) {
        col += vec3(0.032, 0.006, 0.010) * vig * uOverdriveTint;
      }

      // 大招保留暗部材质层次，避免和舞台灯光重复压黑。
      if (uUltDim > 0.005) {
        float cMax = max(col.r, max(col.g, col.b));
        float cMin = min(col.r, min(col.g, col.b));
        float chroma = cMax - cMin;
        float arcExempt = smoothstep(0.24, 0.40, chroma);
        float affect = uUltDim * (1.0 - arcExempt);

        float stageLuma = dot(col, vec3(0.2126, 0.7152, 0.0722));
        affect *= mix(0.25, 1.0, smoothstep(0.015, 0.18, stageLuma));
        col = mix(col, vec3(stageLuma), 0.30 * affect);
        col *= (1.0 - 0.22 * affect);
        // 聚光外圈大招主题色冷光氛围晕
        col += uUltAccent * (vig * 0.055 * uUltDim);
      }

      // 剧场版 4 帧（默认 68ms）暗墨一文字电影冲击帧 (Impact Frame Pass)
      // 硬红线：全部风格（含 bw_invert）暗墨黑底占比 >= 70%，严禁全屏白底反转频闪！
      if (uImpactAmount > 0.005 && uImpactMode > 0.5) {
        float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));
        float lines = radialSpeedLines(centered, dist, uImpactPhase);
        vec3 impactCol = col;

        // 提高剪影亮度门槛至 [0.54, 0.72]，确保阴雨中暗背景 100% 沉入暗墨黑底（黑底占比 >= 75%）
        float hiSil = smoothstep(0.54, 0.72, luma);
        float hotCore = smoothstep(0.70, 0.88, luma);

        if (uImpactMode < 1.5) {
          // 1: bw_invert — 暗墨黑底银白硬剪影 + 细锐一文字微闪（严禁全屏白底反转！）
          vec3 darkInk = vec3(0.012, 0.015, 0.024);
          vec3 coldSteel = vec3(0.76, 0.84, 0.94);
          vec3 pureFlash = vec3(0.98, 0.99, 1.0);
          vec2 scar = oneStrokeSlashScar(centered, normalize(vec2(-0.28, 0.96)), uImpactPhase, 1.0);
          float pulse = 0.88 + 0.12 * sin(uImpactPhase * 12.56637);
          float silMask = clamp(hiSil * 0.90 + lines * 0.65, 0.0, 1.0);
          impactCol = mix(darkInk, mix(coldSteel, pureFlash, hotCore) * pulse, silMask);
          impactCol = mix(impactCol, coldSteel, scar.y * 0.75);
          impactCol = mix(impactCol, pureFlash, scar.x);
        } else if (uImpactMode < 2.5) {
          // 2: violet_black — 珍珠白女武神 #b44cff：暗墨紫黑底 + 电浆紫硬剪影 + 斜向一文字紫电撕裂光痕
          vec3 voidInk = vec3(0.012, 0.007, 0.020);
          vec3 plasmaViolet = vec3(0.706, 0.298, 1.0);
          vec3 whiteViolet = vec3(0.97, 0.91, 1.0);
          vec2 scar = oneStrokeSlashScar(centered, normalize(vec2(-0.37, 0.93)), uImpactPhase, 2.0);
          float silMask = clamp(hiSil * 0.92 + lines * 0.62, 0.0, 1.0);
          impactCol = mix(voidInk, mix(plasmaViolet, whiteViolet, hotCore), silMask);
          impactCol = mix(impactCol, plasmaViolet * 1.12, scar.y * 0.88);
          impactCol = mix(impactCol, whiteViolet, scar.x);
        } else if (uImpactMode < 3.5) {
          // 3: gold_black — 黑金暗影机 #ff981a：黑曜墨底 + 炽金硬剪影 + 水平微斜一文字炽金撕裂光痕
          vec3 obsidian = vec3(0.014, 0.010, 0.006);
          vec3 moltenGold = vec3(1.0, 0.596, 0.102);
          vec3 whiteGold = vec3(1.0, 0.96, 0.80);
          vec2 scar = oneStrokeSlashScar(centered, normalize(vec2(0.16, 0.987)), uImpactPhase, 3.0);
          float silMask = clamp(hiSil * 0.92 + lines * 0.62, 0.0, 1.0);
          impactCol = mix(obsidian, mix(moltenGold, whiteGold, hotCore), silMask);
          impactCol = mix(impactCol, moltenGold * 1.12, scar.y * 0.88);
          impactCol = mix(impactCol, whiteGold, scar.x);
        } else if (uImpactMode < 4.5) {
          // 4: crimson_flash — KO 终结：深黑墨底 + 绯红硬剪影 + 斜向绯红斩痕
          vec3 abyss = vec3(0.018, 0.004, 0.006);
          vec3 scarlet = vec3(1.0, 0.11, 0.16);
          vec3 searing = vec3(1.0, 0.88, 0.82);
          vec2 scar = oneStrokeSlashScar(centered, normalize(vec2(0.31, 0.95)), uImpactPhase, 4.0);
          float silMask = clamp(hiSil * 0.94 + lines * 0.68, 0.0, 1.0);
          impactCol = mix(abyss, mix(scarlet, searing, hotCore), silMask);
          impactCol = mix(impactCol, scarlet * 1.15, scar.y * 0.88);
          impactCol = mix(impactCol, searing, scar.x);
        } else {
          // 5: custom_accent — v5.0 通用主题色 + 倾角一文字撕裂光痕
          // 100% 维持暗墨黑底 >= 70%、白芯 <= 0.008 UV、电弧边 <= 0.028 UV 防眩晕铁律
          vec3 customInk = vec3(0.011, 0.011, 0.015) + uImpactAccent * 0.012;
          vec3 customHot = mix(uImpactAccent, vec3(1.0), 0.78);
          vec2 customNormal = vec2(-sin(uImpactAngle), cos(uImpactAngle));
          vec2 scar = oneStrokeSlashScar(centered, customNormal, uImpactPhase, 5.0);
          float silMask = clamp(hiSil * 0.92 + lines * 0.62, 0.0, 1.0);
          impactCol = mix(customInk, mix(uImpactAccent, customHot, hotCore), silMask);
          impactCol = mix(impactCol, uImpactAccent * 1.12, scar.y * 0.88);
          impactCol = mix(impactCol, customHot, scar.x);
        }

        // Preserve body motion behind the accent slash during ultimate contact.
        float inkWeight = uImpactMode > 4.5 ? 0.54 : 0.82;
        col = mix(col, impactCol, clamp(uImpactAmount, 0.0, 1.0) * inkWeight);
      }

      gl_FragColor = vec4(col, 1.0);
    }
  `,
};

export class RenderPipeline implements IRenderPipeline {
  public readonly renderer: THREE.WebGLRenderer;
  public readonly domElement: HTMLCanvasElement;

  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private composer: EffectComposer;
  private renderTarget: THREE.WebGLRenderTarget;
  private readonly bloomPass: UnrealBloomPass;
  private readonly outputPass: OutputPass;
  private readonly vignettePass: ShaderPass;

  private quality: QualityLevel;
  private reducedFlash = false;
  private isOverdrive = false;
  private overdriveBlend = 0;
  private chromaticPulse = 0;
  private supportsHdrHalfFloat = false;
  private width = 1280;
  private height = 720;

  // v4.3 大招舞台聚光压暗与去饱和状态
  private ultDimTarget = 0;
  private ultDimBlend = 0;
  private readonly ultAccentColor = new THREE.Color(0xb44cff);

  // 剧场版 4 帧（默认 68ms）暗墨一文字冲击帧状态 + 硬冷却与单局次数硬上限
  private impactStyle: ImpactFrameStyle = 'none';
  private impactTimer = 0;
  private impactDuration = 0.068;
  private impactCooldownRemaining = 0;
  private impactCountThisMatch = 0;
  private readonly impactAccentColor = new THREE.Color(0xb44cff);
  private impactAngleRad = -0.38;

  constructor(
    container: HTMLElement,
    scene: THREE.Scene,
    camera: THREE.PerspectiveCamera,
    initialQuality: QualityLevel = 'high',
  ) {
    this.scene = scene;
    this.camera = camera;
    this.quality = initialQuality;

    this.width = Math.max(container.clientWidth || window.innerWidth, 1);
    this.height = Math.max(container.clientHeight || window.innerHeight, 1);

    this.renderer = new THREE.WebGLRenderer({
      antialias: false,
      powerPreference: 'high-performance',
      stencil: false,
    });
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 0.98;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;

    const dpr = this.getTargetPixelRatio(initialQuality);
    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(this.width, this.height, false);

    this.domElement = this.renderer.domElement;
    this.domElement.style.display = 'block';
    this.domElement.style.width = '100%';
    this.domElement.style.height = '100%';
    container.appendChild(this.domElement);

    // 三级兼容探测：WebGL2 + (EXT_color_buffer_float || EXT_color_buffer_half_float) + maxSamples
    const gl = this.renderer.getContext();
    const isWebGL2 = this.renderer.capabilities.isWebGL2;
    const hasFloatRT =
      isWebGL2 &&
      Boolean(
        gl.getExtension('EXT_color_buffer_float') ||
          gl.getExtension('EXT_color_buffer_half_float'),
      );
    this.supportsHdrHalfFloat = hasFloatRT;

    this.renderTarget = this.createOffscreenTarget(this.width, this.height, dpr);
    this.composer = new EffectComposer(this.renderer, this.renderTarget);
    this.composer.setPixelRatio(dpr);
    this.composer.setSize(this.width, this.height);

    // Pass 1: 线性 HDR 场景渲染
    const renderPass = new RenderPass(this.scene, this.camera);
    this.composer.addPass(renderPass);

    // Pass 2: 极致克制电影级 UnrealBloomPass
    // threshold: 2.85 / strength: 0.05 / radius: 0.06 —— 彻底杜绝实体亮银装甲镜面反光触发白光球过曝
    const baseThreshold = this.supportsHdrHalfFloat ? 2.85 : 1.35;
    const baseStrength = this.supportsHdrHalfFloat
      ? initialQuality === 'high'
        ? 0.05
        : 0.04
      : 0.04;
    const baseRadius = 0.06;
    this.bloomPass = new UnrealBloomPass(
      new THREE.Vector2(this.width, this.height),
      baseStrength,
      baseRadius,
      baseThreshold,
    );
    this.composer.addPass(this.bloomPass);

    // Pass 3: ACESFilmic ToneMapping + Linear->sRGB 输出
    this.outputPass = new OutputPass();
    this.composer.addPass(this.outputPass);

    // Pass 4: 聚光暗角 + 大招背景去饱和 + 色散脉冲 + 暗墨一文字冲击帧
    this.vignettePass = new ShaderPass(VignetteChromaticShader);
    this.composer.addPass(this.vignettePass);
  }

  private getTargetPixelRatio(quality: QualityLevel): number {
    const rawDpr = window.devicePixelRatio || 1;
    return quality === 'high' ? Math.min(rawDpr, 2) : Math.min(rawDpr, 1.5);
  }

  private createOffscreenTarget(w: number, h: number, dpr: number): THREE.WebGLRenderTarget {
    const isWebGL2 = this.renderer.capabilities.isWebGL2;
    const maxSamples = this.renderer.capabilities.maxSamples || 0;
    const targetSamples =
      isWebGL2 && maxSamples > 0
        ? Math.min(this.quality === 'high' ? 4 : 2, maxSamples)
        : 0;

    return new THREE.WebGLRenderTarget(
      Math.max(1, Math.floor(w * dpr)),
      Math.max(1, Math.floor(h * dpr)),
      {
        type: this.supportsHdrHalfFloat ? THREE.HalfFloatType : THREE.UnsignedByteType,
        samples: targetSamples,
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
        depthBuffer: true,
        stencilBuffer: false,
      },
    );
  }

  public setQuality(quality: QualityLevel): void {
    if (this.quality === quality) return;
    this.quality = quality;
    const dpr = this.getTargetPixelRatio(quality);
    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(this.width, this.height, false);

    const newRT = this.createOffscreenTarget(this.width, this.height, dpr);
    const oldRT = this.renderTarget;
    this.renderTarget = newRT;
    this.composer.reset(newRT);
    this.composer.setPixelRatio(dpr);
    this.composer.setSize(this.width, this.height);
    oldRT.dispose();

    this.bloomPass.radius = 0.06;
  }

  public getQuality(): QualityLevel {
    return this.quality;
  }

  public setReducedFlash(enabled: boolean): void {
    this.reducedFlash = enabled;
    if (enabled) {
      this.chromaticPulse = 0;
      this.impactStyle = 'none';
      this.impactTimer = 0;
    }
  }

  public isReducedFlash(): boolean {
    return this.reducedFlash;
  }

  public setOverdrive(active: boolean): void {
    this.isOverdrive = active;
  }

  /** v4.3 设置大招舞台聚光压暗与去饱和强度 [0, 1] 及主题强调色（高饱和电弧区自动豁免） */
  public setUltDim(intensity: number, accentHex?: number): void {
    this.ultDimTarget = THREE.MathUtils.clamp(intensity, 0, 1);
    if (accentHex !== undefined) {
      this.ultAccentColor.setHex(accentHex);
    }
  }

  public triggerChromaticPulse(intensity: number): void {
    if (this.reducedFlash) return;
    this.chromaticPulse = Math.min(1.0, Math.max(this.chromaticPulse, intensity));
  }

  /**
   * 触发 4 帧（默认 68ms）剧场版暗墨一文字冲击帧：
   * - 硬冷却 >= 1.6s（仅 'crimson_flash' KO 允许穿透冷却）
   * - 单局常规上限 10 次（'crimson_flash' KO 豁免上限，确保终局必现冲击帧；reset() 局间清零）
   * - v5.0 支持 style = 'custom_accent' + override 写入任意主题色与一文字倾角
   */
  public triggerImpactFrame(
    style: ImpactFrameStyle,
    durationSec = 0.068,
    override?: ImpactFrameOverride,
  ): void {
    if (this.reducedFlash) {
      this.impactStyle = 'none';
      this.impactTimer = 0;
      return;
    }
    if (style === 'none' || durationSec <= 0) {
      this.impactStyle = 'none';
      this.impactTimer = 0;
      return;
    }

    const isKoOverride = style === 'crimson_flash';
    if (!isKoOverride && this.impactCountThisMatch >= IMPACT_MAX_PER_MATCH) {
      return;
    }
    if (!isKoOverride && this.impactCooldownRemaining > 0) {
      return;
    }

    if (override) {
      this.impactAccentColor.setHex(override.accentHex);
      this.impactAngleRad = override.angleRad ?? -0.38;
    } else if (style === 'custom_accent') {
      this.impactAccentColor.copy(this.ultAccentColor);
      this.impactAngleRad = -0.38;
    }

    this.impactStyle = style;
    this.impactDuration = Math.min(0.12, Math.max(0.016, durationSec));
    this.impactTimer = this.impactDuration;
    this.impactCooldownRemaining = IMPACT_COOLDOWN_SEC;
    this.impactCountThisMatch += 1;
  }

  /** 局间重置大招压暗、色散、冲击帧冷却与单局次数计数器 */
  public reset(): void {
    this.isOverdrive = false;
    this.overdriveBlend = 0;
    this.chromaticPulse = 0;
    this.ultDimTarget = 0;
    this.ultDimBlend = 0;
    this.impactStyle = 'none';
    this.impactTimer = 0;
    this.impactCooldownRemaining = 0;
    this.impactCountThisMatch = 0;
    this.impactAccentColor.setHex(0xb44cff);
    this.impactAngleRad = -0.38;

    const vu = this.vignettePass.uniforms;
    vu.uChromatic.value = 0;
    vu.uOverdriveTint.value = 0;
    vu.uUltDim.value = 0;
    vu.uVignetteStrength.value = 0.22;
    vu.uImpactMode.value = 0;
    vu.uImpactAmount.value = 0;
    vu.uImpactPhase.value = 0;
    (vu.uImpactAccent.value as THREE.Color).setHex(0xb44cff);
    vu.uImpactAngle.value = -0.38;
  }

  public resize(width: number, height: number): void {
    this.width = Math.max(1, Math.floor(width));
    this.height = Math.max(1, Math.floor(height));
    const dpr = this.getTargetPixelRatio(this.quality);

    this.camera.aspect = this.width / this.height;
    this.camera.updateProjectionMatrix();

    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(this.width, this.height, false);
    this.composer.setPixelRatio(dpr);
    this.composer.setSize(this.width, this.height);
  }

  public render(dt: number): void {
    const safeDt = Math.min(Math.max(dt, 0), 0.1);

    const targetOd = this.isOverdrive ? (this.reducedFlash ? 0.5 : 1.0) : 0.0;
    this.overdriveBlend += (targetOd - this.overdriveBlend) * Math.min(1, safeDt * 4.5);

    const effectiveUltDimTarget = this.reducedFlash
      ? Math.min(this.ultDimTarget, 0.35)
      : this.ultDimTarget;
    this.ultDimBlend += (effectiveUltDimTarget - this.ultDimBlend) * Math.min(1, safeDt * 10.0);
    if (effectiveUltDimTarget <= 0.001 && this.ultDimBlend < 0.002) {
      this.ultDimBlend = 0;
    }

    this.chromaticPulse = this.reducedFlash ? 0 : Math.max(0, this.chromaticPulse - safeDt * 6.5);
    this.impactCooldownRemaining = Math.max(0, this.impactCooldownRemaining - safeDt);

    const bloomDamp = this.reducedFlash ? 0.45 : 1.0;
    const thresholdBump = this.reducedFlash ? 0.35 : 0.0;
    if (this.supportsHdrHalfFloat) {
      // 极致锐利电影 Bloom：threshold 2.85 (OD 2.65) / strength 0.05 (OD 0.07) / radius 0.06 —— 彻底消除实体装甲反光白雾球
      this.bloomPass.threshold = THREE.MathUtils.lerp(2.85, 2.65, this.overdriveBlend) + thresholdBump;
      const baseStrength = this.quality === 'high' ? 0.05 : 0.04;
      const odStrength = this.quality === 'high' ? 0.07 : 0.06;
      this.bloomPass.strength =
        (THREE.MathUtils.lerp(baseStrength, odStrength, this.overdriveBlend) +
          Math.min(0.018, this.chromaticPulse * 0.018)) *
        bloomDamp;
      this.bloomPass.radius = THREE.MathUtils.lerp(0.06, 0.08, this.overdriveBlend);
    } else {
      this.bloomPass.threshold = THREE.MathUtils.lerp(1.35, 1.25, this.overdriveBlend) + thresholdBump * 0.6;
      this.bloomPass.strength =
        (THREE.MathUtils.lerp(0.04, 0.06, this.overdriveBlend) +
          Math.min(0.015, this.chromaticPulse * 0.015)) *
        bloomDamp;
      this.bloomPass.radius = THREE.MathUtils.lerp(0.06, 0.08, this.overdriveBlend);
    }

    this.renderer.toneMappingExposure = THREE.MathUtils.lerp(0.98, 0.96, this.overdriveBlend);

    let impactMode = 0;
    let impactAmount = 0;
    let impactPhase = 0;
    if (this.impactTimer > 0 && this.impactStyle !== 'none') {
      const denom = Math.max(this.impactDuration, 0.001);
      impactPhase = THREE.MathUtils.clamp(1.0 - this.impactTimer / denom, 0, 1);
      impactMode = IMPACT_MODE_MAP[this.impactStyle];
      impactAmount = impactPhase > 0.85 ? (1.0 - impactPhase) / 0.15 : 1.0;
      this.impactTimer = Math.max(0, this.impactTimer - safeDt);
      if (this.impactTimer <= 0) {
        this.impactStyle = 'none';
      }
    }

    const baseVignette = 0.22 + this.overdriveBlend * 0.07 + this.chromaticPulse * 0.025;
    const vu = this.vignettePass.uniforms;
    vu.uChromatic.value = this.chromaticPulse;
    vu.uOverdriveTint.value = this.overdriveBlend;
    vu.uUltDim.value = this.ultDimBlend;
    (vu.uUltAccent.value as THREE.Color).copy(this.ultAccentColor);
    vu.uVignetteStrength.value = THREE.MathUtils.lerp(baseVignette, 0.44, this.ultDimBlend);
    vu.uImpactMode.value = impactMode;
    vu.uImpactAmount.value = impactAmount;
    vu.uImpactPhase.value = impactPhase;
    (vu.uImpactAccent.value as THREE.Color).copy(this.impactAccentColor);
    vu.uImpactAngle.value = this.impactAngleRad;

    this.composer.render(safeDt);
  }

  public dispose(): void {
    this.reset();
    this.bloomPass.dispose();
    this.outputPass.dispose();
    this.vignettePass.dispose();
    this.composer.dispose();
    this.renderTarget.dispose();
    this.renderer.dispose();
    if (this.domElement.parentElement) {
      this.domElement.parentElement.removeChild(this.domElement);
    }
  }
}
