/**
 * 《单词侏罗纪》2D Canvas 横版战场渲染器
 * - 高清 DPR 自适应缩放，零外链图片，纯矢量手绘卡通风格
 * - 还原夕阳火山峡谷、左右龙巢+恐龙蛋+护盾穹顶
 * - 4 种恐龙独立造型与步态/挥翼/扑咬动画：剑龙 / 三角龙 / 翼龙 / 霸王龙
 * - 陨石火球轨迹、冲击波、翼龙风弹与伤害飘字
 */

import {
  LEFT_NEST_X,
  RIGHT_NEST_X,
  WORLD_WIDTH,
  type BattleSide,
  type DinoUnit,
  type VocabBattleEngine,
} from './VocabBattleEngine';

export class VocabBattleRenderer {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private reducedFlash = false;

  public constructor(canvas: HTMLCanvasElement, reducedFlash = false) {
    this.canvas = canvas;
    const context = canvas.getContext('2d');
    if (!context) {
      throw new Error('2D canvas context unavailable');
    }
    this.ctx = context;
    this.reducedFlash = reducedFlash;
  }

  public setReducedFlash(reduced: boolean): void {
    this.reducedFlash = reduced;
  }

  public render(engine: VocabBattleEngine, paused = false): void {
    const rect = this.canvas.getBoundingClientRect();
    const cssW = Math.max(320, Math.floor(rect.width));
    const cssH = Math.max(150, Math.floor(rect.height));
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const targetW = Math.floor(cssW * dpr);
    const targetH = Math.floor(cssH * dpr);

    if (this.canvas.width !== targetW || this.canvas.height !== targetH) {
      this.canvas.width = targetW;
      this.canvas.height = targetH;
    }

    const ctx = this.ctx;
    ctx.save();
    ctx.scale(dpr, dpr);

    // 轻微震屏（受护眼减闪开关保护）
    if (!this.reducedFlash && engine.shakeTime > 0 && engine.shakeMagnitude > 0) {
      const mag = engine.shakeMagnitude * Math.min(1, engine.shakeTime * 3);
      ctx.translate((Math.random() - 0.5) * mag, (Math.random() - 0.5) * mag);
    }

    const scaleX = cssW / WORLD_WIDTH;
    const groundY = cssH * 0.78;
    const unitScaleBase = Math.max(0.62, Math.min(1.18, cssH / 235));

    this.drawBackdrop(ctx, cssW, cssH, groundY, engine);
    this.drawNest(ctx, LEFT_NEST_X * scaleX, groundY, 'left', engine.left.nestHp, engine.left.nestMaxHp, engine.left.shieldHp, engine.left.nestHitFlash, unitScaleBase, engine.elapsedSec);
    this.drawNest(ctx, RIGHT_NEST_X * scaleX, groundY, 'right', engine.right.nestHp, engine.right.nestMaxHp, engine.right.shieldHp, engine.right.nestHitFlash, unitScaleBase, engine.elapsedSec);

    // 按 y 层级绘制恐龙，保证前后遮挡自然
    const sortedUnits = [...engine.units].sort((a, b) => a.laneOffset - b.laneOffset);
    for (const u of sortedUnits) {
      this.drawDino(ctx, u, scaleX, groundY, unitScaleBase);
    }

    this.drawProjectiles(ctx, engine, scaleX, groundY, unitScaleBase);
    this.drawMeteors(ctx, engine, scaleX, groundY, cssH);
    this.drawCallouts(ctx, engine, scaleX, cssH);

    // 战场中央阶段横幅（例如「双倍成长 · 词意突破」）
    if (engine.bannerTimer > 0 && engine.bannerText) {
      const alpha = Math.min(1, engine.bannerTimer * 1.6);
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.font = `800 ${Math.round(Math.max(12, Math.min(17, cssW * 0.018)))}px "PingFang SC", "Microsoft YaHei", sans-serif`;
      const textW = ctx.measureText(engine.bannerText).width;
      const bw = textW + 34;
      const bh = 30;
      const bx = (cssW - bw) / 2;
      const by = 12;
      ctx.fillStyle = engine.doubleGrowth ? 'rgba(234, 88, 12, 0.92)' : 'rgba(67, 20, 7, 0.82)';
      this.roundRect(ctx, bx, by, bw, bh, 15);
      ctx.fill();
      ctx.strokeStyle = '#fde68a';
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.fillStyle = '#fffbeb';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(engine.bannerText, cssW / 2, by + bh / 2 + 0.5);
      ctx.restore();
    }

    if (paused) {
      ctx.save();
      ctx.fillStyle = 'rgba(15, 10, 24, 0.52)';
      ctx.fillRect(0, 0, cssW, cssH);
      ctx.fillStyle = '#fef08a';
      ctx.font = '900 24px "PingFang SC", "Microsoft YaHei", sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('⏸ 战斗已暂停', cssW / 2, cssH / 2);
      ctx.restore();
    }

    ctx.restore();
  }

  private drawBackdrop(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    groundY: number,
    engine: VocabBattleEngine,
  ): void {
    // 侏罗纪夕阳天空渐变（双倍成长阶段更炽热）
    const sky = ctx.createLinearGradient(0, 0, 0, groundY);
    if (engine.doubleGrowth) {
      sky.addColorStop(0, '#581c87');
      sky.addColorStop(0.45, '#be185d');
      sky.addColorStop(0.82, '#f97316');
      sky.addColorStop(1, '#fde047');
    } else {
      sky.addColorStop(0, '#4c1d95');
      sky.addColorStop(0.38, '#9d174d');
      sky.addColorStop(0.76, '#f97316');
      sky.addColorStop(1, '#fcd34d');
    }
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, w, groundY + 4);

    // 太阳光晕
    const sunX = w * 0.5;
    const sunY = groundY * 0.72;
    const sunR = Math.min(w, h) * 0.19;
    const sunGrad = ctx.createRadialGradient(sunX, sunY, sunR * 0.15, sunX, sunY, sunR * 1.9);
    sunGrad.addColorStop(0, 'rgba(255, 251, 235, 0.95)');
    sunGrad.addColorStop(0.45, 'rgba(253, 224, 71, 0.55)');
    sunGrad.addColorStop(1, 'rgba(251, 146, 60, 0)');
    ctx.fillStyle = sunGrad;
    ctx.beginPath();
    ctx.arc(sunX, sunY, sunR * 1.9, 0, Math.PI * 2);
    ctx.fill();

    // 缓缓飘动的云朵
    ctx.fillStyle = 'rgba(255, 237, 213, 0.28)';
    for (let i = 0; i < 4; i++) {
      const cx = ((w * (0.15 + i * 0.26) + engine.elapsedSec * (7 + i * 2.5)) % (w + 140)) - 70;
      const cy = h * (0.14 + (i % 2) * 0.1);
      ctx.beginPath();
      ctx.ellipse(cx, cy, 42, 12, 0, 0, Math.PI * 2);
      ctx.ellipse(cx + 22, cy - 6, 28, 11, 0, 0, Math.PI * 2);
      ctx.fill();
    }

    // 远景火山剪影
    ctx.fillStyle = '#5b2149';
    ctx.beginPath();
    ctx.moveTo(w * 0.34, groundY);
    ctx.lineTo(w * 0.455, groundY * 0.36);
    ctx.lineTo(w * 0.495, groundY * 0.36);
    ctx.lineTo(w * 0.62, groundY);
    ctx.closePath();
    ctx.fill();

    // 火山口熔岩微光与轻烟
    ctx.fillStyle = 'rgba(251, 146, 60, 0.65)';
    ctx.beginPath();
    ctx.ellipse(w * 0.475, groundY * 0.365, w * 0.02, 5, 0, 0, Math.PI * 2);
    ctx.fill();
    const smokeDrift = Math.sin(engine.elapsedSec * 1.4) * 8;
    ctx.fillStyle = 'rgba(254, 215, 170, 0.25)';
    ctx.beginPath();
    ctx.arc(w * 0.475 + smokeDrift, groundY * 0.28, 14, 0, Math.PI * 2);
    ctx.arc(w * 0.49 + smokeDrift * 1.3, groundY * 0.2, 20, 0, Math.PI * 2);
    ctx.fill();

    // 中景台地与山脉
    ctx.fillStyle = '#7c2d4a';
    ctx.beginPath();
    ctx.moveTo(0, groundY);
    ctx.lineTo(0, groundY * 0.64);
    ctx.lineTo(w * 0.14, groundY * 0.56);
    ctx.lineTo(w * 0.26, groundY * 0.68);
    ctx.lineTo(w * 0.38, groundY * 0.6);
    ctx.lineTo(w * 0.56, groundY * 0.72);
    ctx.lineTo(w * 0.74, groundY * 0.55);
    ctx.lineTo(w * 0.88, groundY * 0.65);
    ctx.lineTo(w, groundY * 0.58);
    ctx.lineTo(w, groundY);
    ctx.closePath();
    ctx.fill();

    // 史前棕榈剪影
    this.drawPalmSilhouette(ctx, w * 0.19, groundY, 26);
    this.drawPalmSilhouette(ctx, w * 0.81, groundY, 24);

    // 地面草坡 + 泥土战道
    ctx.fillStyle = '#3f8f3b';
    ctx.fillRect(0, groundY - 6, w, 14);
    const dirt = ctx.createLinearGradient(0, groundY + 6, 0, h);
    dirt.addColorStop(0, '#c2783c');
    dirt.addColorStop(0.55, '#9a5424');
    dirt.addColorStop(1, '#6b3614');
    ctx.fillStyle = dirt;
    ctx.fillRect(0, groundY + 6, w, h - groundY);

    // 战道中线标石
    ctx.strokeStyle = 'rgba(255, 243, 199, 0.25)';
    ctx.setLineDash([6, 6]);
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(w / 2, groundY + 6);
    ctx.lineTo(w / 2, h - 4);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  private drawPalmSilhouette(ctx: CanvasRenderingContext2D, x: number, groundY: number, height: number): void {
    ctx.save();
    ctx.strokeStyle = '#4a1d35';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(x, groundY);
    ctx.quadraticCurveTo(x - 5, groundY - height * 0.55, x + 3, groundY - height);
    ctx.stroke();
    ctx.fillStyle = '#4a1d35';
    for (let a = -2; a <= 2; a++) {
      ctx.beginPath();
      ctx.ellipse(x + 3 + a * 8, groundY - height + Math.abs(a) * 2, 10, 3.5, a * 0.35, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  private drawNest(
    ctx: CanvasRenderingContext2D,
    x: number,
    groundY: number,
    side: BattleSide,
    hp: number,
    maxHp: number,
    shieldHp: number,
    hitFlash: number,
    s: number,
    elapsedSec: number,
  ): void {
    ctx.save();
    ctx.translate(x, groundY + 4);
    const isLeft = side === 'left';

    // 龙巢阴影
    ctx.fillStyle = 'rgba(0,0,0,0.28)';
    ctx.beginPath();
    ctx.ellipse(0, 6 * s, 44 * s, 11 * s, 0, 0, Math.PI * 2);
    ctx.fill();

    // 岩石底座与洞口
    const rockMain = hitFlash > 0.2 && !this.reducedFlash ? '#ffffff' : isLeft ? '#c2410c' : '#1d4ed8';
    const rockDark = isLeft ? '#7c2d12' : '#1e3a8a';
    const eggFill = isLeft ? '#fef3c7' : '#e0f2fe';
    const spotFill = isLeft ? '#f97316' : '#0284c7';

    ctx.fillStyle = rockDark;
    ctx.beginPath();
    ctx.moveTo(-40 * s, 4 * s);
    ctx.lineTo(-32 * s, -42 * s);
    ctx.lineTo(-8 * s, -58 * s);
    ctx.lineTo(18 * s, -52 * s);
    ctx.lineTo(38 * s, -22 * s);
    ctx.lineTo(42 * s, 4 * s);
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = rockMain;
    ctx.beginPath();
    ctx.moveTo(-34 * s, 4 * s);
    ctx.lineTo(-26 * s, -36 * s);
    ctx.lineTo(-4 * s, -50 * s);
    ctx.lineTo(18 * s, -44 * s);
    ctx.lineTo(32 * s, -18 * s);
    ctx.lineTo(35 * s, 4 * s);
    ctx.closePath();
    ctx.fill();

    // 巢穴内洞口
    ctx.fillStyle = '#29150e';
    ctx.beginPath();
    ctx.ellipse(isLeft ? 8 * s : -8 * s, -12 * s, 16 * s, 18 * s, 0, 0, Math.PI * 2);
    ctx.fill();

    // 龙巢里的两颗斑点恐龙蛋
    const drawEgg = (ex: number, ey: number, erx: number, ery: number, rot: number): void => {
      ctx.save();
      ctx.translate(ex, ey);
      ctx.rotate(rot);
      ctx.fillStyle = eggFill;
      ctx.beginPath();
      ctx.ellipse(0, 0, erx, ery, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = spotFill;
      ctx.beginPath();
      ctx.arc(-erx * 0.25, -ery * 0.2, erx * 0.26, 0, Math.PI * 2);
      ctx.arc(erx * 0.28, ery * 0.15, erx * 0.22, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    };
    drawEgg((isLeft ? 4 : -4) * s, -6 * s, 8 * s, 11 * s, -0.15);
    drawEgg((isLeft ? 14 : -14) * s, -4 * s, 7 * s, 9.5 * s, 0.2);

    // 部落小旗
    ctx.strokeStyle = '#fde68a';
    ctx.lineWidth = 2.4 * s;
    ctx.beginPath();
    ctx.moveTo(0, -52 * s);
    ctx.lineTo(0, -78 * s);
    ctx.stroke();
    ctx.fillStyle = isLeft ? '#f97316' : '#0ea5e9';
    ctx.beginPath();
    ctx.moveTo(0, -78 * s);
    ctx.lineTo((isLeft ? 22 : -22) * s, -71 * s);
    ctx.lineTo(0, -64 * s);
    ctx.closePath();
    ctx.fill();

    // 基地血条
    const barW = 72 * s;
    const barH = 8 * s;
    const bx = -barW / 2;
    const by = -94 * s;
    ctx.fillStyle = 'rgba(15, 23, 42, 0.78)';
    this.roundRect(ctx, bx - 1.5, by - 1.5, barW + 3, barH + 3, 4);
    ctx.fill();
    const ratio = Math.max(0, Math.min(1, hp / Math.max(1, maxHp)));
    ctx.fillStyle = isLeft ? '#fb923c' : '#38bdf8';
    this.roundRect(ctx, bx, by, barW * ratio, barH, 3);
    ctx.fill();

    // 护盾穹顶特效
    if (shieldHp > 0) {
      const pulse = 0.75 + Math.sin(elapsedSec * 6) * 0.15;
      ctx.strokeStyle = `rgba(56, 189, 248, ${pulse.toFixed(2)})`;
      ctx.fillStyle = 'rgba(56, 189, 248, 0.18)';
      ctx.lineWidth = 3 * s;
      ctx.beginPath();
      ctx.arc(0, -14 * s, 54 * s, Math.PI, 0, false);
      ctx.lineTo(54 * s, 6 * s);
      ctx.lineTo(-54 * s, 6 * s);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    }

    ctx.restore();
  }

  private drawDino(
    ctx: CanvasRenderingContext2D,
    u: DinoUnit,
    scaleX: number,
    groundY: number,
    sBase: number,
  ): void {
    const px = u.x * scaleX;
    const py = groundY + 6 + u.laneOffset * sBase;
    const facing = u.side === 'left' ? 1 : -1;
    const pop = 1 + Math.sin(u.spawnPop * Math.PI) * 0.25;
    const s = sBase * u.species.scale * pop;
    const bob = u.species.flying
      ? Math.sin(u.walkPhase) * 6 * s
      : Math.abs(Math.sin(u.walkPhase)) * -4.5 * s;
    const lunge = Math.sin(u.attackAnim * Math.PI) * 9 * s;

    ctx.save();
    ctx.translate(px, py);

    // 地面影子
    ctx.fillStyle = 'rgba(0,0,0,0.24)';
    ctx.beginPath();
    ctx.ellipse(0, u.species.flying ? -u.laneOffset * sBase + 4 : 4 * s, 18 * s, 5.5 * s, 0, 0, Math.PI * 2);
    ctx.fill();

    ctx.save();
    ctx.translate(facing * lunge, bob);
    ctx.scale(facing, 1);

    const flash = u.hitFlash > 0.25 && !this.reducedFlash;
    const isLeft = u.side === 'left';

    if (u.species.kind === 'stegosaurus') {
      this.drawStegosaurus(ctx, s, isLeft, flash, u.walkPhase);
    } else if (u.species.kind === 'triceratops') {
      this.drawTriceratops(ctx, s, isLeft, flash, u.walkPhase);
    } else if (u.species.kind === 'pterodactyl') {
      this.drawPterodactyl(ctx, s, isLeft, flash, u.walkPhase);
    } else {
      this.drawTRex(ctx, s, isLeft, flash, u.walkPhase);
    }

    ctx.restore();

    // 受伤时显示简洁小血条
    if (u.hp < u.maxHp) {
      const bw = 34 * s;
      const bh = 4.5 * s;
      const topY = -44 * s + bob;
      ctx.fillStyle = 'rgba(15, 23, 42, 0.72)';
      ctx.fillRect(-bw / 2, topY, bw, bh);
      ctx.fillStyle = isLeft ? '#fb923c' : '#38bdf8';
      ctx.fillRect(-bw / 2, topY, bw * Math.max(0, u.hp / u.maxHp), bh);
    }

    ctx.restore();
  }

  private drawStegosaurus(
    ctx: CanvasRenderingContext2D,
    s: number,
    isLeft: boolean,
    flash: boolean,
    phase: number,
  ): void {
    const body = flash ? '#ffffff' : isLeft ? '#f97316' : '#0ea5e9';
    const belly = flash ? '#ffffff' : isLeft ? '#fed7aa' : '#bae6fd';
    const plate = flash ? '#ffffff' : isLeft ? '#facc15' : '#34d399';
    const legSwing = Math.sin(phase) * 3.5 * s;

    // 尾部 + 尾刺
    ctx.fillStyle = body;
    ctx.beginPath();
    ctx.moveTo(-12 * s, -12 * s);
    ctx.lineTo(-29 * s, -16 * s);
    ctx.lineTo(-14 * s, -5 * s);
    ctx.closePath();
    ctx.fill();

    // 背部菱形骨板（剑龙标志）
    ctx.fillStyle = plate;
    const plates = [
      [-12, -23],
      [-4, -29],
      [4, -27],
      [11, -21],
    ];
    for (const [px, py] of plates) {
      ctx.beginPath();
      ctx.moveTo(px! * s, (py! - 7) * s);
      ctx.lineTo((px! + 4.5) * s, py! * s);
      ctx.lineTo(px! * s, (py! + 5) * s);
      ctx.lineTo((px! - 4.5) * s, py! * s);
      ctx.closePath();
      ctx.fill();
    }

    // 腿
    ctx.fillStyle = body;
    this.roundRect(ctx, -11 * s + legSwing, -8 * s, 6.5 * s, 11 * s, 3 * s);
    ctx.fill();
    this.roundRect(ctx, 5 * s - legSwing, -8 * s, 6.5 * s, 11 * s, 3 * s);
    ctx.fill();

    // 身体
    ctx.fillStyle = body;
    ctx.beginPath();
    ctx.ellipse(0, -13 * s, 16 * s, 11 * s, -0.05, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = belly;
    ctx.beginPath();
    ctx.ellipse(1 * s, -9 * s, 11 * s, 5.5 * s, 0, 0, Math.PI * 2);
    ctx.fill();

    // 头部与呆萌大眼
    ctx.fillStyle = body;
    ctx.beginPath();
    ctx.ellipse(17 * s, -14 * s, 7.5 * s, 5.8 * s, 0.1, 0, Math.PI * 2);
    ctx.fill();
    this.drawCuteEye(ctx, 19.5 * s, -15.5 * s, 2.2 * s);
  }

  private drawTriceratops(
    ctx: CanvasRenderingContext2D,
    s: number,
    isLeft: boolean,
    flash: boolean,
    phase: number,
  ): void {
    const body = flash ? '#ffffff' : isLeft ? '#ea580c' : '#2563eb';
    const frill = flash ? '#ffffff' : isLeft ? '#fbbf24' : '#38bdf8';
    const horn = '#fef9c3';
    const legSwing = Math.sin(phase) * 3.5 * s;

    // 粗壮四肢
    ctx.fillStyle = body;
    this.roundRect(ctx, -14 * s + legSwing, -9 * s, 7.5 * s, 12 * s, 3 * s);
    ctx.fill();
    this.roundRect(ctx, 4 * s - legSwing, -9 * s, 7.5 * s, 12 * s, 3 * s);
    ctx.fill();

    // 尾巴与圆润厚甲身体
    ctx.beginPath();
    ctx.moveTo(-14 * s, -14 * s);
    ctx.lineTo(-27 * s, -10 * s);
    ctx.lineTo(-14 * s, -6 * s);
    ctx.closePath();
    ctx.fill();

    ctx.beginPath();
    ctx.ellipse(-2 * s, -15 * s, 17 * s, 12 * s, 0, 0, Math.PI * 2);
    ctx.fill();

    // 标志性扇形头盾
    ctx.fillStyle = frill;
    ctx.beginPath();
    ctx.ellipse(10 * s, -22 * s, 8 * s, 13 * s, -0.35, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = body;
    ctx.lineWidth = 2 * s;
    ctx.stroke();

    // 头部
    ctx.fillStyle = body;
    ctx.beginPath();
    ctx.ellipse(16 * s, -16 * s, 10 * s, 8 * s, 0.05, 0, Math.PI * 2);
    ctx.fill();

    // 三根白角
    ctx.fillStyle = horn;
    ctx.beginPath();
    ctx.moveTo(16 * s, -21 * s);
    ctx.lineTo(29 * s, -28 * s);
    ctx.lineTo(19 * s, -18 * s);
    ctx.closePath();
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(23 * s, -16 * s);
    ctx.lineTo(31 * s, -20 * s);
    ctx.lineTo(25 * s, -13 * s);
    ctx.closePath();
    ctx.fill();

    this.drawCuteEye(ctx, 18.5 * s, -17.5 * s, 2.3 * s);
  }

  private drawPterodactyl(
    ctx: CanvasRenderingContext2D,
    s: number,
    isLeft: boolean,
    flash: boolean,
    phase: number,
  ): void {
    const body = flash ? '#ffffff' : isLeft ? '#f59e0b' : '#06b6d4';
    const wing = flash ? '#ffffff' : isLeft ? '#ef4444' : '#3b82f6';
    const flap = Math.sin(phase * 1.4) * 14 * s;

    // 后翼
    ctx.fillStyle = wing;
    ctx.beginPath();
    ctx.moveTo(-4 * s, -16 * s);
    ctx.lineTo(-22 * s, -28 * s - flap * 0.7);
    ctx.lineTo(4 * s, -10 * s);
    ctx.closePath();
    ctx.fill();

    // 躯干
    ctx.fillStyle = body;
    ctx.beginPath();
    ctx.ellipse(0, -14 * s, 12 * s, 6.5 * s, -0.1, 0, Math.PI * 2);
    ctx.fill();

    // 前翼（大幅扇动）
    ctx.fillStyle = wing;
    ctx.beginPath();
    ctx.moveTo(-2 * s, -15 * s);
    ctx.lineTo(-18 * s, -32 * s + flap);
    ctx.lineTo(10 * s, -16 * s);
    ctx.closePath();
    ctx.fill();

    // 头冠与长喙
    ctx.fillStyle = body;
    ctx.beginPath();
    ctx.moveTo(4 * s, -18 * s);
    ctx.lineTo(-6 * s, -27 * s);
    ctx.lineTo(12 * s, -20 * s);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = '#fde047';
    ctx.beginPath();
    ctx.moveTo(10 * s, -18 * s);
    ctx.lineTo(29 * s, -15 * s);
    ctx.lineTo(10 * s, -12 * s);
    ctx.closePath();
    ctx.fill();

    this.drawCuteEye(ctx, 11 * s, -16.5 * s, 2.2 * s);
  }

  private drawTRex(
    ctx: CanvasRenderingContext2D,
    s: number,
    isLeft: boolean,
    flash: boolean,
    phase: number,
  ): void {
    const body = flash ? '#ffffff' : isLeft ? '#dc2626' : '#1d4ed8';
    const belly = flash ? '#ffffff' : isLeft ? '#fde68a' : '#93c5fd';
    const crest = '#facc15';
    const legSwing = Math.sin(phase) * 4.5 * s;

    // 霸主光环
    ctx.save();
    ctx.strokeStyle = isLeft ? 'rgba(251, 191, 36, 0.55)' : 'rgba(56, 189, 248, 0.55)';
    ctx.lineWidth = 2 * s;
    ctx.beginPath();
    ctx.ellipse(0, 2 * s, 24 * s, 7 * s, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();

    // 强壮大尾巴
    ctx.fillStyle = body;
    ctx.beginPath();
    ctx.moveTo(-8 * s, -19 * s);
    ctx.lineTo(-34 * s, -14 * s);
    ctx.lineTo(-10 * s, -8 * s);
    ctx.closePath();
    ctx.fill();

    // 粗壮双腿
    this.roundRect(ctx, -9 * s + legSwing, -11 * s, 8 * s, 14 * s, 3.5 * s);
    ctx.fill();
    this.roundRect(ctx, 2 * s - legSwing, -11 * s, 8 * s, 14 * s, 3.5 * s);
    ctx.fill();

    // 身体与亮色肚皮
    ctx.beginPath();
    ctx.ellipse(-1 * s, -18 * s, 14 * s, 13 * s, -0.25, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = belly;
    ctx.beginPath();
    ctx.ellipse(4 * s, -15 * s, 7.5 * s, 9.5 * s, -0.2, 0, Math.PI * 2);
    ctx.fill();

    // 标志性迷你小手
    ctx.strokeStyle = body;
    ctx.lineWidth = 3 * s;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(9 * s, -18 * s);
    ctx.lineTo(15 * s, -14 * s);
    ctx.stroke();

    // 霸气大头 + 张嘴白牙
    ctx.fillStyle = body;
    this.roundRect(ctx, 2 * s, -39 * s, 23 * s, 15 * s, 6 * s);
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    for (let t = 0; t < 3; t++) {
      ctx.beginPath();
      ctx.moveTo((13 + t * 3.8) * s, -24.5 * s);
      ctx.lineTo((14.8 + t * 3.8) * s, -20.5 * s);
      ctx.lineTo((16.6 + t * 3.8) * s, -24.5 * s);
      ctx.closePath();
      ctx.fill();
    }

    // 霸王龙皇冠角
    ctx.fillStyle = crest;
    ctx.beginPath();
    ctx.moveTo(6 * s, -39 * s);
    ctx.lineTo(8 * s, -45 * s);
    ctx.lineTo(11 * s, -40 * s);
    ctx.lineTo(14 * s, -46 * s);
    ctx.lineTo(17 * s, -39 * s);
    ctx.closePath();
    ctx.fill();

    this.drawCuteEye(ctx, 13.5 * s, -33 * s, 2.7 * s);
  }

  private drawCuteEye(ctx: CanvasRenderingContext2D, x: number, y: number, r: number): void {
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(x, y, r * 1.25, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#0f172a';
    ctx.beginPath();
    ctx.arc(x + r * 0.3, y, r * 0.72, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(x + r * 0.5, y - r * 0.3, r * 0.28, 0, Math.PI * 2);
    ctx.fill();
  }

  private drawProjectiles(
    ctx: CanvasRenderingContext2D,
    engine: VocabBattleEngine,
    scaleX: number,
    groundY: number,
    s: number,
  ): void {
    for (const p of engine.projectiles) {
      const px = p.x * scaleX;
      const py = groundY + p.yOffset * s * 0.65;
      ctx.save();
      ctx.fillStyle = p.side === 'left' ? '#fb923c' : '#38bdf8';
      ctx.beginPath();
      ctx.ellipse(px, py, 9 * s, 4.5 * s, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#fffbeb';
      ctx.beginPath();
      ctx.arc(px + (p.vx > 0 ? 3 : -3) * s, py, 2.5 * s, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }

  private drawMeteors(
    ctx: CanvasRenderingContext2D,
    engine: VocabBattleEngine,
    scaleX: number,
    groundY: number,
    cssH: number,
  ): void {
    for (const m of engine.meteors) {
      const targetX = m.x * scaleX;
      if (m.progress < 0.75) {
        const t = m.progress / 0.75;
        const startX = targetX + (m.side === 'left' ? -110 : 110);
        const startY = -30;
        const curX = startX + (targetX - startX) * t;
        const curY = startY + (groundY - startY) * t;

        // 火焰拖尾
        const grad = ctx.createLinearGradient(curX, curY, startX, startY);
        grad.addColorStop(0, 'rgba(254, 240, 138, 0.95)');
        grad.addColorStop(0.4, 'rgba(249, 115, 22, 0.75)');
        grad.addColorStop(1, 'rgba(239, 68, 68, 0)');
        ctx.strokeStyle = grad;
        ctx.lineWidth = 14;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(curX, curY);
        ctx.lineTo(curX - (targetX - startX) * 0.35, curY - (groundY - startY) * 0.35);
        ctx.stroke();

        // 陨石核心
        ctx.fillStyle = '#7c2d12';
        ctx.beginPath();
        ctx.arc(curX, curY, 12, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#fde047';
        ctx.beginPath();
        ctx.arc(curX + 2, curY + 2, 6, 0, Math.PI * 2);
        ctx.fill();
      } else {
        // 落地冲击波
        const bt = (m.progress - 0.75) / 0.6;
        const alpha = Math.max(0, 1 - bt);
        const r = 18 + bt * Math.min(95, cssH * 0.45);
        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.strokeStyle = '#fb923c';
        ctx.lineWidth = 6 * (1 - bt * 0.6);
        ctx.beginPath();
        ctx.ellipse(targetX, groundY + 4, r, r * 0.36, 0, 0, Math.PI * 2);
        ctx.stroke();
        ctx.fillStyle = 'rgba(254, 215, 170, 0.45)';
        ctx.beginPath();
        ctx.arc(targetX, groundY, r * 0.55, Math.PI, 0);
        ctx.fill();
        ctx.restore();
      }
    }
  }

  private drawCallouts(
    ctx: CanvasRenderingContext2D,
    engine: VocabBattleEngine,
    scaleX: number,
    cssH: number,
  ): void {
    for (const c of engine.callouts) {
      const alpha = Math.max(0, 1 - c.life / c.maxLife);
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.font = `${c.big ? 900 : 800} ${c.big ? 16 : 13}px "PingFang SC", "Microsoft YaHei", sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const cx = Math.max(54, Math.min(WORLD_WIDTH * scaleX - 54, c.x * scaleX));
      const cy = Math.max(24, c.yNorm * cssH);
      ctx.lineWidth = 3.5;
      ctx.strokeStyle = 'rgba(15, 23, 42, 0.82)';
      ctx.strokeText(c.text, cx, cy);
      ctx.fillStyle = c.color;
      ctx.fillText(c.text, cx, cy);
      ctx.restore();
    }
  }

  private roundRect(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    w: number,
    h: number,
    r: number,
  ): void {
    const rr = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + rr, y);
    ctx.lineTo(x + w - rr, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + rr);
    ctx.lineTo(x + w, y + h - rr);
    ctx.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
    ctx.lineTo(x + rr, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - rr);
    ctx.lineTo(x, y + rr);
    ctx.quadraticCurveTo(x, y, x + rr, y);
    ctx.closePath();
  }
}
