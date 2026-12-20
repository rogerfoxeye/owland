/**
 * Three.js HDR 极克制电影后处理渲染管线 (RenderPipeline — v4.0)
 * 实拍级阴雨楼顶电影调色与后处理架构：
 * - WebGLRenderer({ antialias: false }) + ACESFilmicToneMapping (0.98) + SRGBColorSpace + PCFShadowMap
 * - 三级兼容兜底：WebGL2 + (EXT_color_buffer_float || EXT_color_buffer_half_float) + maxSamples MSAA
 * - Pass 顺序：RenderPass
 *              -> 极致克制 UnrealBloomPass (HalfFloat threshold 1.55 / strength 0.12 / radius 0.10)
 *                 绝不让珍珠白机甲或湿润停机坪发白糊光晕，仅让拳锋火花/蓄力重拳/远景霓虹泛出刀锋级紧致辉光
 *              -> OutputPass (ACESFilmic + sRGB)
 *              -> 极轻电影暗角 (uVignetteStrength: 0.22) + 极重事件微色散 + 剧场版 Impact Frame Pass
 * - GLSL 严守 max(..., 0.0001)、d*d 与 atan 零向量防 NaN 规范。
 */

import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import type { ImpactFrameStyle, IRenderPipeline, QualityLevel } from '../../types/game';

const IMPACT_MODE_MAP: Record<ImpactFrameStyle, number> = {
  none: 0,
  bw_invert: 1,
  gold_black: 2,
  crimson_flash: 3,
};

const VignetteChromaticShader = {
  uniforms: {
    tDiffuse: { value: null as THREE.Texture | null },
    uChromatic: { value: 0.0 },
    uVignetteStrength: { value: 0.22 },
    uOverdriveTint: { value: 0.0 },
    uImpactMode: { value: 0.0 },    // 0 = none, 1 = bw_invert, 2 = gold_black, 3 = crimson_flash
    uImpactAmount: { value: 0.0 },  // [0, 1] 冲击帧混合强度
    uImpactPhase: { value: 0.0 },   // [0, 1] 冲击帧时间推进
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
    uniform float uImpactMode;
    uniform float uImpactAmount;
    uniform float uImpactPhase;

    varying vec2 vUv;

    float hash11(float p) {
      p = fract(p * 0.1031);
      p *= p + 33.33;
      p *= p + p;
      return fract(p);
    }

    // 剧场版原画级径向冲击速度线 (严格保护 atan 零向量防 D3D11 NaN)
    float radialSpeedLines(vec2 centered, float dist, float phase) {
      float ang = dist > 0.0001 ? atan(centered.y, centered.x) : 0.0;
      float sectorA = floor((ang + 3.14159265) * 18.0 + floor(phase * 3.0) * 7.0);
      float sectorB = floor((ang + 3.14159265) * 34.0 - floor(phase * 4.0) * 11.0);
      float streakA = step(0.66, hash11(sectorA)) * smoothstep(0.35, 0.92, abs(sin(ang * 18.0)));
      float streakB = step(0.74, hash11(sectorB)) * smoothstep(0.45, 0.95, abs(sin(ang * 34.0 + 1.3)));
      float edgeMask = smoothstep(0.18, 0.62, dist);
      return clamp((streakA * 0.85 + streakB * 0.65) * edgeMask, 0.0, 1.0);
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

      // 极轻电影暗角 (默认 0.22)，保持冷雨雾楼顶广阔通透的电影取景感
      float vig = smoothstep(0.44, 0.96, dist);
      float vigFactor = 1.0 - vig * uVignetteStrength;
      col *= vigFactor;
      if (uOverdriveTint > 0.01) {
        col += vec3(0.032, 0.006, 0.010) * vig * uOverdriveTint;
      }

      // 剧场版 2~3 帧电影冲击帧 (Impact Frame Pass)
      if (uImpactAmount > 0.005 && uImpactMode > 0.5) {
        float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));
        float lines = radialSpeedLines(centered, dist, uImpactPhase);
        vec3 impactCol = col;

        if (uImpactMode < 1.5) {
          // 1: bw_invert — 亮度二值硬剪影 + 径向速度线
          float hardSil = smoothstep(0.24, 0.35, luma);
          float invertHalf = step(0.48, uImpactPhase);
          vec3 darkInk = vec3(0.014, 0.018, 0.028);
          vec3 pureFlash = vec3(0.97, 0.985, 1.0);
          vec3 firstFrame = mix(darkInk, pureFlash, clamp(hardSil + lines * 0.85, 0.0, 1.0));
          vec3 secondFrame = mix(pureFlash, darkInk, clamp(hardSil + lines * 0.88, 0.0, 1.0));
          impactCol = mix(firstFrame, secondFrame, invertHalf);
        } else if (uImpactMode < 2.5) {
          // 2: gold_black — 完美弹反 / 重拳对撞：纯黑底 + 炽金硬高光剪影
          float goldSil = smoothstep(0.22, 0.35, luma);
          float hotCore = smoothstep(0.56, 0.76, luma);
          vec3 obsidian = vec3(0.012, 0.010, 0.008);
          vec3 moltenGold = vec3(1.0, 0.78, 0.18);
          vec3 whiteGold = vec3(1.0, 0.95, 0.72);
          float mask = clamp(goldSil + lines * 0.72, 0.0, 1.0);
          impactCol = mix(obsidian, mix(moltenGold, whiteGold, hotCore), mask);
        } else {
          // 3: crimson_flash — KO 终结：深黑底 + 绯红硬剪影
          float crimSil = smoothstep(0.20, 0.33, luma);
          float blastCore = smoothstep(0.58, 0.78, luma);
          vec3 abyss = vec3(0.018, 0.003, 0.005);
          vec3 scarlet = vec3(1.0, 0.09, 0.14);
          vec3 searing = vec3(1.0, 0.82, 0.76);
          float mask = clamp(crimSil + lines * 0.78, 0.0, 1.0);
          impactCol = mix(abyss, mix(scarlet, searing, blastCore), mask);
        }

        col = mix(col, impactCol, clamp(uImpactAmount, 0.0, 1.0) * 0.18);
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
  private isOverdrive = false;
  private overdriveBlend = 0;
  private chromaticPulse = 0;
  private supportsHdrHalfFloat = false;
  private width = 1280;
  private height = 720;

  // 剧场版 2~3 帧电影冲击帧状态
  private impactStyle: ImpactFrameStyle = 'none';
  private impactTimer = 0;
  private impactDuration = 0.045;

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
    // threshold: 1.55 / strength: 0.12 / radius: 0.10 —— 珍珠白与黑金金属边缘刀锋级锐利
    const baseThreshold = this.supportsHdrHalfFloat ? 1.55 : 0.98;
    const baseStrength = this.supportsHdrHalfFloat
      ? initialQuality === 'high'
        ? 0.12
        : 0.10
      : 0.10;
    const baseRadius = 0.10;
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

    // Pass 4: 极轻电影暗角 (0.22) + 色散脉冲 + 冲击帧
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

    this.bloomPass.radius = 0.10;
  }

  public getQuality(): QualityLevel {
    return this.quality;
  }

  public setOverdrive(active: boolean): void {
    this.isOverdrive = active;
  }

  public triggerChromaticPulse(intensity: number): void {
    this.chromaticPulse = Math.min(1.0, Math.max(this.chromaticPulse, intensity));
  }

  /** 触发 2~3 帧（默认 45ms）电影原画级冲击帧：黑白反色 / 黑金 / 绯红硬剪影 */
  public triggerImpactFrame(style: ImpactFrameStyle, durationSec = 0.045): void {
    if (style === 'none' || durationSec <= 0) {
      this.impactStyle = 'none';
      this.impactTimer = 0;
      return;
    }
    this.impactStyle = style;
    this.impactDuration = Math.min(0.12, Math.max(0.016, durationSec));
    this.impactTimer = this.impactDuration;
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

    const targetOd = this.isOverdrive ? 1.0 : 0.0;
    this.overdriveBlend += (targetOd - this.overdriveBlend) * Math.min(1, safeDt * 4.5);

    this.chromaticPulse = Math.max(0, this.chromaticPulse - safeDt * 6.5);

    if (this.supportsHdrHalfFloat) {
      // 极致锐利电影 Bloom：threshold 1.55 (OD 1.48) / strength 0.12 (OD 0.16, 色散最多 +0.025) / radius 0.10 (OD 0.12)
      this.bloomPass.threshold = THREE.MathUtils.lerp(1.55, 1.48, this.overdriveBlend);
      const baseStrength = this.quality === 'high' ? 0.12 : 0.10;
      const odStrength = this.quality === 'high' ? 0.16 : 0.14;
      this.bloomPass.strength =
        THREE.MathUtils.lerp(baseStrength, odStrength, this.overdriveBlend) +
        Math.min(0.025, this.chromaticPulse * 0.025);
      this.bloomPass.radius = THREE.MathUtils.lerp(0.10, 0.12, this.overdriveBlend);
    } else {
      this.bloomPass.threshold = THREE.MathUtils.lerp(0.98, 0.92, this.overdriveBlend);
      this.bloomPass.strength =
        THREE.MathUtils.lerp(0.10, 0.14, this.overdriveBlend) +
        Math.min(0.02, this.chromaticPulse * 0.02);
      this.bloomPass.radius = THREE.MathUtils.lerp(0.10, 0.12, this.overdriveBlend);
    }

    this.renderer.toneMappingExposure =
      THREE.MathUtils.lerp(0.98, 0.96, this.overdriveBlend) + this.chromaticPulse * 0.015;

    let impactMode = 0;
    let impactAmount = 0;
    let impactPhase = 0;
    if (this.impactTimer > 0 && this.impactStyle !== 'none') {
      const denom = Math.max(this.impactDuration, 0.001);
      impactPhase = THREE.MathUtils.clamp(1.0 - this.impactTimer / denom, 0, 1);
      impactMode = IMPACT_MODE_MAP[this.impactStyle];
      impactAmount = impactPhase > 0.88 ? (1.0 - impactPhase) / 0.12 : 1.0;
      this.impactTimer = Math.max(0, this.impactTimer - safeDt);
      if (this.impactTimer <= 0) {
        this.impactStyle = 'none';
      }
    }

    const vu = this.vignettePass.uniforms;
    vu.uChromatic.value = this.chromaticPulse;
    vu.uOverdriveTint.value = this.overdriveBlend;
    vu.uVignetteStrength.value =
      0.22 + this.overdriveBlend * 0.07 + this.chromaticPulse * 0.08;
    vu.uImpactMode.value = impactMode;
    vu.uImpactAmount.value = impactAmount;
    vu.uImpactPhase.value = impactPhase;

    this.composer.render(safeDt);
  }

  public dispose(): void {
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
