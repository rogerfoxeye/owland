/**
 * 雨雾赛博摩天楼顶实拍电影级光棚与阴雨天幕反射系统 (CyberEnvironment — v4.0)
 * - 告别死黑外太空：冷灰蓝城市雨雾大气透视 FogExp2(0x283546, 0.0082)，
 *   在中暗冷灰蓝背景下让黑金机甲（深邃碳黑 + 拉丝金）与珍珠白机甲（陶瓷冷白）同时拥有极致剪影分离度；
 * - 程序化阴雨天幕柔光反射箱 PMREM：顶部柔和阴云白灰漫射天光 + 锐利冷白倒角反光条 + 远景暖橙/冷青城市微光条，
 *   赋予珍珠白机甲玉石/车漆般温润冷白反光、赋予黑金机甲锋利高级金属高光、赋予湿润停机坪自然倒影；
 * - 主方向光 keyLight：冷白阴天穿云主光 (0xeef4ff, 强度 2.1, 侧上 42° 投射 2048x2048 PCF 清晰阴影)；
 * - 相机相对轮廓背光：冷白雨雾轮廓背光 (0xd8ecff, 1.25) + 极克制暖橙远处广告牌回光 (0xff9452, 0.42)；
 * - 半球阴雨天光 hemiLight：天空 #6f86a2 / 湿地面 #1a202b，强度 0.55。
 */

import * as THREE from 'three';
import type { ArenaRenderState } from '../../types/game';

export class CyberEnvironment {
  private readonly scene: THREE.Scene;
  private readonly envRT: THREE.WebGLRenderTarget;
  private readonly keyLight: THREE.DirectionalLight;
  private readonly coolRimLight: THREE.DirectionalLight;
  private readonly warmRimLight: THREE.DirectionalLight;
  private readonly hemiLight: THREE.HemisphereLight;
  private readonly fog: THREE.FogExp2;

  // 复用热循环临时向量，零 GC 分配
  private readonly tmpForward = new THREE.Vector3();
  private readonly tmpRight = new THREE.Vector3();
  private readonly tmpFocus = new THREE.Vector3();

  private readonly baseFogColor = new THREE.Color(0x283546);
  private readonly overdriveFogColor = new THREE.Color(0x1d2736);
  private readonly ultFogColor = new THREE.Color(0x0a0f18);
  private readonly baseBgColor = new THREE.Color(0x243040);
  private readonly ultBgColor = new THREE.Color(0x0a0f18);
  private readonly sceneBackground = new THREE.Color(0x243040);
  private readonly baseWarmColor = new THREE.Color(0xff9452);
  private readonly overdriveWarmColor = new THREE.Color(0xff6b3d);

  constructor(scene: THREE.Scene, renderer: THREE.WebGLRenderer) {
    this.scene = scene;

    // 1. 冷灰蓝城市雨雾大气透视（精准匹配天球地平色与远景摩天楼层次）
    this.fog = new THREE.FogExp2(0x283546, 0.0082);
    this.scene.fog = this.fog;
    this.scene.background = this.sceneBackground;

    // 2. 程序化构建阴雨天幕柔光反射箱 PMREM
    this.envRT = this.buildProceduralCyberPMREM(renderer);
    this.scene.environment = this.envRT.texture;
    this.scene.environmentIntensity = 1.0;

    // 3. 主方向光 Key Light：冷白阴天穿云主光 (0xeef4ff, 强度 2.1, 侧上 ~42° 投射 2048 PCF 阴影)
    // 方位 (22, 26, 18) -> 水平距离 sqrt(22^2+18^2)=28.43, 仰角 atan2(26, 28.43) ≈ 42.4°
    this.keyLight = new THREE.DirectionalLight(0xeef4ff, 2.1);
    this.keyLight.position.set(22, 26, 18);
    this.keyLight.castShadow = true;
    this.keyLight.shadow.mapSize.set(2048, 2048);
    this.keyLight.shadow.camera.left = -24;
    this.keyLight.shadow.camera.right = 24;
    this.keyLight.shadow.camera.top = 24;
    this.keyLight.shadow.camera.bottom = -24;
    this.keyLight.shadow.camera.near = 4;
    this.keyLight.shadow.camera.far = 85;
    this.keyLight.shadow.bias = -0.00035;
    this.keyLight.shadow.normalBias = 0.025;
    this.scene.add(this.keyLight);
    this.scene.add(this.keyLight.target);

    // 4. 相机相对轮廓背光 A：锐利冷白雨雾背光 (0xd8ecff, 强度 1.25)
    this.coolRimLight = new THREE.DirectionalLight(0xd8ecff, 1.25);
    this.coolRimLight.position.set(-20.0, 10.5, -16.0);
    this.scene.add(this.coolRimLight);
    this.scene.add(this.coolRimLight.target);

    // 5. 相机相对轮廓背光 B：极克制暖橙远处广告牌回光 (0xff9452, 强度 0.42)
    this.warmRimLight = new THREE.DirectionalLight(0xff9452, 0.42);
    this.warmRimLight.position.set(19.0, 4.5, -16.0);
    this.scene.add(this.warmRimLight);
    this.scene.add(this.warmRimLight.target);

    // 6. 阴雨天光半球补光 (天 #6f86a2 / 湿地面 #1a202b, 强度 0.55)
    this.hemiLight = new THREE.HemisphereLight(0x6f86a2, 0x1a202b, 0.55);
    this.scene.add(this.hemiLight);
  }

  /**
   * 离屏构建阴雨天幕柔光反射箱 PMREM：
   * - 顶部大面积柔和阴云白灰天光：赋予珍珠白机甲玉石/车漆般温润顺滑的冷白反光；
   * - 精准布置高对比冷白金属高光带：在黑金机甲曲面与拉丝金边上切出锋利高级反光；
   * - 远景低位克制暖橙/冷青城市广告反射微光条：让湿润停机坪与机甲甲片映出高级赛博都市色温；
   * - 深冷灰底部漫射：保证黑金机甲底面有清晰建筑与地面回光层次。
   */
  private buildProceduralCyberPMREM(renderer: THREE.WebGLRenderer): THREE.WebGLRenderTarget {
    const pmrem = new THREE.PMREMGenerator(renderer);
    pmrem.compileEquirectangularShader();

    const envScene = new THREE.Scene();
    envScene.background = new THREE.Color(0x283546);

    const disposables: { dispose(): void }[] = [];
    const track = <T extends { dispose(): void }>(obj: T): T => {
      disposables.push(obj);
      return obj;
    };

    // (A) 顶部阴雨天幕柔和冷白灰穹顶（均匀柔光箱，绝不出现生硬色块或油斑）
    const overcastDomeGeo = track(
      new THREE.SphereGeometry(28, 28, 18, 0, Math.PI * 2, 0, Math.PI * 0.54),
    );
    const overcastDomeMat = track(
      new THREE.MeshBasicMaterial({
        color: new THREE.Color(0x6c829c).multiplyScalar(0.82),
        side: THREE.BackSide,
      }),
    );
    envScene.add(new THREE.Mesh(overcastDomeGeo, overcastDomeMat));

    // (B) 顶部柔和阴云亮斑柔光箱（车漆/玉石质感主反射面，给珍珠白与湿润地板丝滑天光）
    const overheadSoftboxGeo = track(new THREE.PlaneGeometry(24, 14));
    const overheadSoftboxMat = track(
      new THREE.MeshBasicMaterial({
        color: new THREE.Color(0xdbe8f8).multiplyScalar(1.38),
        side: THREE.DoubleSide,
      }),
    );
    const overheadSoftbox = new THREE.Mesh(overheadSoftboxGeo, overheadSoftboxMat);
    overheadSoftbox.position.set(4.5, 19.0, 3.5);
    overheadSoftbox.lookAt(0, 0, 0);
    envScene.add(overheadSoftbox);

    // (C) 两条锐利冷白穿云高光灯带（专为黑金机甲倒角、肩甲与拉丝金边切出高级锐利金属高光）
    const sharpStripGeo = track(new THREE.PlaneGeometry(22, 1.25));
    const sharpStripMatA = track(
      new THREE.MeshBasicMaterial({
        color: new THREE.Color(0xf0f6ff).multiplyScalar(2.15),
        side: THREE.DoubleSide,
      }),
    );
    const sharpStripA = new THREE.Mesh(sharpStripGeo, sharpStripMatA);
    sharpStripA.position.set(-14.0, 14.5, -7.5);
    sharpStripA.lookAt(0, 0, 0);
    envScene.add(sharpStripA);

    const sharpStripMatB = track(
      new THREE.MeshBasicMaterial({
        color: new THREE.Color(0xdceaff).multiplyScalar(1.85),
        side: THREE.DoubleSide,
      }),
    );
    const sharpStripB = new THREE.Mesh(sharpStripGeo, sharpStripMatB);
    sharpStripB.position.set(14.5, 13.0, 8.0);
    sharpStripB.lookAt(0, 0, 0);
    envScene.add(sharpStripB);

    // (D) 远处城市霓虹广告牌克制微光反射条（暖橙 / 冷青各一条，低位柔光，绝不污染主体色）
    const cityAdGeo = track(new THREE.PlaneGeometry(16, 4.2));
    const warmAdMat = track(
      new THREE.MeshBasicMaterial({
        color: new THREE.Color(0xff8c48).multiplyScalar(0.62),
        side: THREE.DoubleSide,
      }),
    );
    const warmAdStrip = new THREE.Mesh(cityAdGeo, warmAdMat);
    warmAdStrip.position.set(16.0, 3.8, -17.5);
    warmAdStrip.lookAt(0, 1.5, 0);
    envScene.add(warmAdStrip);

    const coolAdMat = track(
      new THREE.MeshBasicMaterial({
        color: new THREE.Color(0x56b8ff).multiplyScalar(0.54),
        side: THREE.DoubleSide,
      }),
    );
    const coolAdStrip = new THREE.Mesh(cityAdGeo, coolAdMat);
    coolAdStrip.position.set(-18.0, 4.4, -14.5);
    coolAdStrip.lookAt(0, 1.5, 0);
    envScene.add(coolAdStrip);

    // (E) 湿润混凝土深冷灰底面漫射回光（防黑金机甲下颌/腹甲死黑）
    const floorDomeGeo = track(
      new THREE.SphereGeometry(28, 24, 12, 0, Math.PI * 2, Math.PI * 0.54, Math.PI * 0.46),
    );
    const floorDomeMat = track(
      new THREE.MeshBasicMaterial({
        color: new THREE.Color(0x1b232f).multiplyScalar(0.75),
        side: THREE.BackSide,
      }),
    );
    envScene.add(new THREE.Mesh(floorDomeGeo, floorDomeMat));

    const rt = pmrem.fromScene(envScene, 0.032);
    pmrem.dispose();
    for (const d of disposables) {
      d.dispose();
    }
    return rt;
  }

  /** 每帧同步相机相对冷白雨雾轮廓光、克制暖橙广告回光与城市雨雾大气 */
  public update(camera: THREE.Camera, arenaState: ArenaRenderState): void {
    // 双机对战中点作为光棚跟踪焦点
    this.tmpFocus.set(
      (arenaState.p1Pos.x + arenaState.p2Pos.x) * 0.5,
      2.0,
      (arenaState.p1Pos.z + arenaState.p2Pos.z) * 0.5,
    );

    // 相机水平前向与右向基向量
    camera.getWorldDirection(this.tmpForward);
    this.tmpForward.y = 0;
    if (this.tmpForward.lengthSq() < 1e-5) {
      this.tmpForward.set(0, 0, -1);
    } else {
      this.tmpForward.normalize();
    }
    this.tmpRight.crossVectors(this.tmpForward, THREE.Object3D.DEFAULT_UP).normalize();

    // 1. 主冷白雨雾背光：位于相机后方偏左（约 52°），高 Y = 10.5，稳定切出双机湿润银白边缘轮廓
    const rimRadius = 26.0;
    const coolBack = rimRadius * 0.6157;
    const coolLeft = rimRadius * 0.7880;
    this.coolRimLight.position.set(
      this.tmpFocus.x + this.tmpForward.x * coolBack - this.tmpRight.x * coolLeft,
      10.5,
      this.tmpFocus.z + this.tmpForward.z * coolBack - this.tmpRight.z * coolLeft,
    );
    this.coolRimLight.target.position.copy(this.tmpFocus);
    this.coolRimLight.target.updateMatrixWorld();

    // 2. 辅暖橙远处广告牌回光：位于相机右后低位 Y = 4.5，克制勾勒一丝电影冷暖对比
    const warmBack = 16.5;
    const warmRight = 19.0;
    this.warmRimLight.position.set(
      this.tmpFocus.x + this.tmpForward.x * warmBack + this.tmpRight.x * warmRight,
      4.5,
      this.tmpFocus.z + this.tmpForward.z * warmBack + this.tmpRight.z * warmRight,
    );
    this.warmRimLight.target.position.copy(this.tmpFocus);
    this.warmRimLight.target.updateMatrixWorld();

    // Overdrive 暴雨压沉 & v4.3 大招舞台深压暗 + 反向刀锋银边轮廓光
    const od = THREE.MathUtils.clamp(arenaState.overdriveIntensity, 0, 1);
    const ultDim = THREE.MathUtils.clamp(arenaState.ultDimIntensity, 0, 1);

    this.keyLight.intensity = THREE.MathUtils.lerp(2.1, 1.15, ultDim);
    this.hemiLight.intensity = THREE.MathUtils.lerp(0.55, 0.16, ultDim);
    // 反向提亮冷白背光至 1.45，在大招暗场中切出锋利刀锋银边！
    this.coolRimLight.intensity = THREE.MathUtils.lerp(1.25, 1.45, ultDim);
    this.warmRimLight.intensity = THREE.MathUtils.lerp(0.42 + od * 0.10, 0.22, ultDim);
    this.warmRimLight.color.copy(this.baseWarmColor).lerp(this.overdriveWarmColor, od);

    // 城市雨雾与背景色：ultDim = 1 时压暗至 0x0a0f18，environmentIntensity 压至 0.60；ultDim = 0 完全恢复原值
    this.fog.color
      .copy(this.baseFogColor)
      .lerp(this.overdriveFogColor, od)
      .lerp(this.ultFogColor, ultDim);
    this.fog.density = THREE.MathUtils.lerp(0.0082, 0.0092, od);
    this.sceneBackground.copy(this.baseBgColor).lerp(this.ultBgColor, ultDim);
    this.scene.environmentIntensity = THREE.MathUtils.lerp(1.0, 0.60, ultDim);
  }

  /** 局间重置舞台光照、雾色、背景色与环境反射强度至常规初始值 */
  public reset(): void {
    this.keyLight.intensity = 2.1;
    this.hemiLight.intensity = 0.55;
    this.coolRimLight.intensity = 1.25;
    this.warmRimLight.intensity = 0.42;
    this.warmRimLight.color.copy(this.baseWarmColor);
    this.fog.color.copy(this.baseFogColor);
    this.fog.density = 0.0082;
    this.sceneBackground.copy(this.baseBgColor);
    this.scene.environmentIntensity = 1.0;
  }

  public dispose(): void {
    this.scene.environment = null;
    this.scene.environmentIntensity = 1.0;
    this.scene.fog = null;
    this.envRT.dispose();
    this.keyLight.dispose();
    this.coolRimLight.dispose();
    this.warmRimLight.dispose();
    this.hemiLight.dispose();
    this.scene.remove(
      this.keyLight,
      this.keyLight.target,
      this.coolRimLight,
      this.coolRimLight.target,
      this.warmRimLight,
      this.warmRimLight.target,
      this.hemiLight,
    );
  }
}
