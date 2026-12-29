/**
 * 《单词侏罗纪》2D Canvas 精绘横版战场渲染器
 * - 使用精绘卡通场景（夕阳火山峡谷）+ 红/蓝双阵营龙巢 + 剑龙/三角龙/翼龙/霸王龙透明精灵图
 * - 角色具备 Q 弹挤压拉伸步态、飞行起伏、攻击前冲斩击光效、受击闪白与霸王龙霸主光环
 * - 粒子系统：火山火星、翼龙风火弹、陨石火球与落地冲击波、护盾能量穹顶、漫天伤害飘字
 */

import {
  LEFT_NEST_X,
  RIGHT_NEST_X,
  WORLD_WIDTH,
  type BattleSide,
  type DinoUnit,
  type VocabBattleEngine,
} from './VocabBattleEngine';

type SpriteKey =
  | 'bg-home'
  | 'bg-battle'
  | 'nest-red'
  | 'nest-blue'
  | 'stego-red'
  | 'stego-blue'
  | 'tricera-red'
  | 'tricera-blue'
  | 'ptero-red'
  | 'ptero-blue'
  | 'trex-red'
  | 'trex-blue';

export function jurassicAssetUrl(file: string): string {
  const base = (import.meta.env.BASE_URL || './').replace(/\/+$/, '');
  return `${base}/jurassic/${file.replace(/^\/+/, '')}`;
}

const ASSET_URLS: Readonly<Record<SpriteKey, string>> = {
  'bg-home': jurassicAssetUrl('bg-home.webp'),
  'bg-battle': jurassicAssetUrl('bg-battle.webp'),
  'nest-red': jurassicAssetUrl('nest-red.webp'),
  'nest-blue': jurassicAssetUrl('nest-blue.webp'),
  'stego-red': jurassicAssetUrl('stego-red.webp'),
  'stego-blue': jurassicAssetUrl('stego-blue.webp'),
  'tricera-red': jurassicAssetUrl('tricera-red.webp'),
  'tricera-blue': jurassicAssetUrl('tricera-blue.webp'),
  'ptero-red': jurassicAssetUrl('ptero-red.webp'),
  'ptero-blue': jurassicAssetUrl('ptero-blue.webp'),
  'trex-red': jurassicAssetUrl('trex-red.webp'),
  'trex-blue': jurassicAssetUrl('trex-blue.webp'),
};

const imageCache = new Map<SpriteKey, HTMLImageElement>();
let assetsPreloaded = false;

function getSprite(key: SpriteKey): HTMLImageElement | null {
  let img = imageCache.get(key);
  if (!img) {
    img = new Image();
    img.decoding = 'async';
    img.src = ASSET_URLS[key];
    imageCache.set(key, img);
  }
  return img.complete && img.naturalWidth > 0 ? img : null;
}

export function preloadJurassicAssets(): void {
  if (assetsPreloaded) return;
  assetsPreloaded = true;
  (Object.keys(ASSET_URLS) as SpriteKey[]).forEach((k) => {
    void getSprite(k);
  });
}

function getDinoSpriteKey(u: DinoUnit): SpriteKey {
  const team = u.side === 'left' ? 'red' : 'blue';
  switch (u.species.kind) {
    case 'stegosaurus':
      return `stego-${team}`;
    case 'triceratops':
      return `tricera-${team}`;
    case 'pterodactyl':
      return `ptero-${team}`;
    case 'trex':
      return `trex-${team}`;
  }
}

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
    preloadJurassicAssets();
  }

  public setReducedFlash(reduced: boolean): void {
    this.reducedFlash = reduced;
  }

  public render(engine: VocabBattleEngine, paused = false): void {
    const rect = this.canvas.getBoundingClientRect();
    const cssW = Math.max(320, Math.floor(rect.width));
    const cssH = Math.max(130, Math.floor(rect.height));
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
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';

    // 轻微震屏（受护眼减闪开关保护）
    if (!this.reducedFlash && engine.shakeTime > 0 && engine.shakeMagnitude > 0) {
      const mag = engine.shakeMagnitude * Math.min(1, engine.shakeTime * 3);
      ctx.translate((Math.random() - 0.5) * mag, (Math.random() - 0.5) * mag);
    }

    const scaleX = cssW / WORLD_WIDTH;
    const groundY = cssH * 0.83;
    const unitScaleBase = Math.max(0.64, Math.min(1.25, cssH / 215));

    this.drawBackdrop(ctx, cssW, cssH, groundY, engine);
    this.drawNest(
      ctx,
      LEFT_NEST_X * scaleX,
      groundY,
      'left',
      engine.left.nestHp,
      engine.left.nestMaxHp,
      engine.left.shieldHp,
      engine.left.nestHitFlash,
      unitScaleBase,
      engine.elapsedSec,
    );
    this.drawNest(
      ctx,
      RIGHT_NEST_X * scaleX,
      groundY,
      'right',
      engine.right.nestHp,
      engine.right.nestMaxHp,
      engine.right.shieldHp,
      engine.right.nestHitFlash,
      unitScaleBase,
      engine.elapsedSec,
    );

    // 按纵深排序，让地面与空中单位层次自然
    const sortedUnits = [...engine.units].sort((a, b) => a.laneOffset - b.laneOffset);
    for (const u of sortedUnits) {
      this.drawDino(ctx, u, scaleX, groundY, unitScaleBase, engine.elapsedSec);
    }

    this.drawProjectiles(ctx, engine, scaleX, groundY, unitScaleBase);
    this.drawMeteors(ctx, engine, scaleX, groundY, cssH);
    this.drawCallouts(ctx, engine, scaleX, cssH);

    // 战场顶部阶段横幅（羊皮纸卷轴风格）
    if (engine.bannerTimer > 0 && engine.bannerText) {
      const alpha = Math.min(1, engine.bannerTimer * 1.6);
      ctx.save();
      ctx.globalAlpha = alpha;
      const fontSize = Math.round(Math.max(12, Math.min(16, cssW * 0.017)));
      ctx.font = `900 ${fontSize}px "PingFang SC", "Microsoft YaHei", sans-serif`;
      const textW = ctx.measureText(engine.bannerText).width;
      const bw = textW + 40;
      const bh = 32;
      const bx = (cssW - bw) / 2;
      const by = 10;

      const grad = ctx.createLinearGradient(bx, by, bx, by + bh);
      if (engine.doubleGrowth) {
        grad.addColorStop(0, '#fb923c');
        grad.addColorStop(1, '#dc2626');
      } else {
        grad.addColorStop(0, '#fef3c7');
        grad.addColorStop(1, '#f5d08a');
      }
      ctx.fillStyle = grad;
      this.roundRect(ctx, bx, by, bw, bh, 16);
      ctx.fill();
      ctx.strokeStyle = engine.doubleGrowth ? '#fef08a' : '#78350f';
      ctx.lineWidth = 2.5;
      ctx.stroke();

      ctx.fillStyle = engine.doubleGrowth ? '#fffbeb' : '#451a03';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(engine.bannerText, cssW / 2, by + bh / 2 + 0.5);
      ctx.restore();
    }

    if (paused) {
      ctx.save();
      ctx.fillStyle = 'rgba(28, 15, 8, 0.55)';
      ctx.fillRect(0, 0, cssW, cssH);
      ctx.fillStyle = '#fef08a';
      ctx.strokeStyle = '#451a03';
      ctx.lineWidth = 5;
      ctx.font = '900 26px "PingFang SC", "Microsoft YaHei", sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.strokeText('⏸ 战斗已暂停', cssW / 2, cssH / 2);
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
    const bg = getSprite('bg-battle');
    if (bg) {
      // 以底边对齐的方式铺满画布，确保底部泥土战道完整落位在 groundY 附近
      const imgAspect = bg.naturalWidth / bg.naturalHeight;
      const boxAspect = w / h;
      let sx = 0;
      let sy = 0;
      let sw = bg.naturalWidth;
      let sh = bg.naturalHeight;
      if (boxAspect > imgAspect) {
        // 容器更宽：裁掉一部分顶部天空，保留底部道路与火山
        sh = bg.naturalWidth / boxAspect;
        sy = Math.max(0, (bg.naturalHeight - sh) * 0.88);
      } else {
        sw = bg.naturalHeight * boxAspect;
        sx = (bg.naturalWidth - sw) * 0.5;
      }
      ctx.drawImage(bg, sx, sy, sw, sh, 0, 0, w, h);
    } else {
      // 图片加载前短暂渐变占位
      const sky = ctx.createLinearGradient(0, 0, 0, h);
      sky.addColorStop(0, '#8b5a9e');
      sky.addColorStop(0.55, '#f59e6b');
      sky.addColorStop(0.8, '#e3b278');
      sky.addColorStop(1, '#b67d47');
      ctx.fillStyle = sky;
      ctx.fillRect(0, 0, w, h);
    }

    // 双倍成长阶段：夕阳热浪辉光 + 飘升金色火星粒子
    if (engine.doubleGrowth) {
      const pulse = 0.14 + Math.sin(engine.elapsedSec * 4) * 0.05;
      const heat = ctx.createLinearGradient(0, 0, 0, h);
      heat.addColorStop(0, `rgba(234, 88, 12, ${pulse.toFixed(2)})`);
      heat.addColorStop(0.6, `rgba(251, 146, 60, ${(pulse * 0.55).toFixed(2)})`);
      heat.addColorStop(1, 'rgba(251, 146, 60, 0)');
      ctx.fillStyle = heat;
      ctx.fillRect(0, 0, w, h);

      if (!this.reducedFlash) {
        ctx.fillStyle = 'rgba(254, 240, 138, 0.78)';
        for (let i = 0; i < 14; i++) {
          const seed = i * 73.13;
          const px = ((seed * 19 + engine.elapsedSec * (18 + (i % 4) * 7)) % (w + 20)) - 10;
          const py = h - ((engine.elapsedSec * (36 + (i % 5) * 9) + seed * 11) % (h + 20));
          const r = 1.6 + (i % 3) * 0.9;
          ctx.beginPath();
          ctx.arc(px, py, r, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }

    // 战道中央轻微地面标线，方便判断兵线推力
    ctx.save();
    ctx.strokeStyle = 'rgba(120, 53, 15, 0.22)';
    ctx.setLineDash([5, 5]);
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(w / 2, groundY - 8);
    ctx.lineTo(w / 2, h - 4);
    ctx.stroke();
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
    const isLeft = side === 'left';
    const nestSprite = getSprite(isLeft ? 'nest-red' : 'nest-blue');
    const wobble = hitFlash > 0 ? Math.sin(hitFlash * Math.PI * 4) * 3.5 * s : 0;

    ctx.save();
    ctx.translate(x + wobble, groundY + 10 * s);

    // 地面接触投影
    ctx.fillStyle = 'rgba(42, 20, 8, 0.34)';
    ctx.beginPath();
    ctx.ellipse(0, 2 * s, 54 * s, 12 * s, 0, 0, Math.PI * 2);
    ctx.fill();

    const nestW = 114 * s;
    const nestH = nestSprite ? nestW * (nestSprite.naturalHeight / nestSprite.naturalWidth) : 96 * s;

    if (nestSprite) {
      ctx.save();
      if (hitFlash > 0.2 && !this.reducedFlash) {
        ctx.filter = 'brightness(1.85) saturate(1.2)';
      }
      ctx.drawImage(nestSprite, -nestW / 2, -nestH + 10 * s, nestW, nestH);
      ctx.restore();
    } else {
      ctx.fillStyle = isLeft ? '#c2410c' : '#2563eb';
      ctx.beginPath();
      ctx.arc(0, -28 * s, 38 * s, Math.PI, 0);
      ctx.fill();
    }

    // 龙巢上方木框血条
    const barW = 80 * s;
    const barH = 9 * s;
    const bx = -barW / 2;
    const by = -nestH - 4 * s;
    ctx.fillStyle = '#3b2012';
    this.roundRect(ctx, bx - 2.5, by - 2.5, barW + 5, barH + 5, 5);
    ctx.fill();
    ctx.fillStyle = '#1e293b';
    this.roundRect(ctx, bx, by, barW, barH, 3.5);
    ctx.fill();

    const ratio = Math.max(0, Math.min(1, hp / Math.max(1, maxHp)));
    const hpGrad = ctx.createLinearGradient(bx, by, bx, by + barH);
    if (isLeft) {
      hpGrad.addColorStop(0, '#fde047');
      hpGrad.addColorStop(1, '#ea580c');
    } else {
      hpGrad.addColorStop(0, '#7dd3fc');
      hpGrad.addColorStop(1, '#2563eb');
    }
    ctx.fillStyle = hpGrad;
    if (ratio > 0) {
      this.roundRect(ctx, bx, by, Math.max(4, barW * ratio), barH, 3.5);
      ctx.fill();
    }

    // 护盾能量穹顶特效
    if (shieldHp > 0) {
      const pulse = 0.72 + Math.sin(elapsedSec * 6) * 0.16;
      const r = 64 * s;
      const domeGrad = ctx.createRadialGradient(0, -24 * s, r * 0.25, 0, -24 * s, r);
      domeGrad.addColorStop(0, 'rgba(186, 230, 253, 0.08)');
      domeGrad.addColorStop(0.75, 'rgba(56, 189, 248, 0.25)');
      domeGrad.addColorStop(1, `rgba(125, 211, 252, ${pulse.toFixed(2)})`);
      ctx.fillStyle = domeGrad;
      ctx.strokeStyle = `rgba(186, 230, 253, ${pulse.toFixed(2)})`;
      ctx.lineWidth = 3 * s;
      ctx.beginPath();
      ctx.arc(0, -8 * s, r, Math.PI, 0, false);
      ctx.lineTo(r, 4 * s);
      ctx.lineTo(-r, 4 * s);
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
    elapsedSec: number,
  ): void {
    const px = u.x * scaleX;
    const isFlying = u.species.flying;
    const py = groundY + 8 * sBase + u.laneOffset * sBase * (isFlying ? 0.92 : 0.72);
    const facing = u.side === 'left' ? 1 : -1;

    // 出生弹跳 + 走路 Q 弹挤压拉伸
    const pop = 1 + Math.sin(u.spawnPop * Math.PI) * 0.28;
    const stride = Math.sin(u.walkPhase);
    const hop = isFlying ? stride * 7 * sBase : Math.abs(stride) * -5.5 * sBase;
    const squashX = isFlying ? 1 + stride * 0.04 : 1 + Math.cos(u.walkPhase * 2) * 0.045;
    const squashY = isFlying ? 1 - stride * 0.04 : 1 - Math.cos(u.walkPhase * 2) * 0.045;
    const tilt = isFlying ? stride * 0.09 : stride * 0.055;

    // 攻击前冲动画
    const attackArc = Math.sin(u.attackAnim * Math.PI);
    const lunge = attackArc * 11 * sBase;

    const baseSize =
      u.species.kind === 'trex'
        ? 98
        : u.species.kind === 'triceratops'
        ? 76
        : u.species.kind === 'pterodactyl'
        ? 74
        : 64;
    const sprite = getSprite(getDinoSpriteKey(u));
    const drawW = baseSize * sBase * pop;
    const drawH = sprite ? drawW * (sprite.naturalHeight / sprite.naturalWidth) : drawW * 0.82;

    ctx.save();
    ctx.translate(px, py);

    // 地面接触阴影（随跳跃高度轻微缩放，极增强立体落地感）
    const shadowY = isFlying ? -u.laneOffset * sBase * 0.92 + 2 : 2 * sBase;
    const shadowScale = isFlying ? 0.78 - stride * 0.06 : 1 - Math.abs(stride) * 0.1;
    ctx.fillStyle = 'rgba(42, 20, 8, 0.3)';
    ctx.beginPath();
    ctx.ellipse(0, shadowY, drawW * 0.34 * shadowScale, 6.5 * sBase * shadowScale, 0, 0, Math.PI * 2);
    ctx.fill();

    // 霸王龙专属金色霸主光环
    if (u.species.kind === 'trex') {
      const auraPulse = 0.55 + Math.sin(elapsedSec * 5.5) * 0.2;
      ctx.strokeStyle =
        u.side === 'left'
          ? `rgba(250, 204, 21, ${auraPulse.toFixed(2)})`
          : `rgba(56, 189, 248, ${auraPulse.toFixed(2)})`;
      ctx.lineWidth = 2.6 * sBase;
      ctx.beginPath();
      ctx.ellipse(0, shadowY, drawW * 0.43, 9 * sBase, 0, 0, Math.PI * 2);
      ctx.stroke();
    }

    // 角色本体变换
    ctx.save();
    ctx.translate(facing * lunge, hop);
    ctx.scale(facing * squashX, squashY);
    ctx.rotate(tilt + attackArc * 0.12);

    if (sprite) {
      const hasHitFlash = u.hitFlash > 0.22 && !this.reducedFlash;
      if (hasHitFlash) {
        ctx.filter = 'brightness(2.1) contrast(1.05)';
      }
      ctx.drawImage(sprite, -drawW / 2, -drawH + 6 * sBase, drawW, drawH);
      if (hasHitFlash) {
        ctx.filter = 'none';
      }
    } else {
      ctx.fillStyle = u.side === 'left' ? '#f97316' : '#0ea5e9';
      ctx.beginPath();
      ctx.ellipse(0, -drawH * 0.45, drawW * 0.35, drawH * 0.35, 0, 0, Math.PI * 2);
      ctx.fill();
    }

    // 近战扑咬弧光特效
    if (!isFlying && u.attackAnim > 0.35) {
      ctx.strokeStyle = u.species.kind === 'trex' ? '#fde047' : '#fffbeb';
      ctx.lineWidth = (u.species.kind === 'trex' ? 4.5 : 3) * sBase;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.arc(drawW * 0.36, -drawH * 0.48, drawW * 0.26, -0.85, 0.75);
      ctx.stroke();
    }

    ctx.restore();

    // 受伤时显示精致小血条
    if (u.hp < u.maxHp) {
      const bw = Math.max(34, drawW * 0.56);
      const bh = 5 * sBase;
      const topY = -drawH + hop - 3 * sBase;
      ctx.fillStyle = '#3b2012';
      this.roundRect(ctx, -bw / 2 - 1.5, topY - 1.5, bw + 3, bh + 3, 3);
      ctx.fill();
      ctx.fillStyle = '#1e293b';
      ctx.fillRect(-bw / 2, topY, bw, bh);
      ctx.fillStyle = u.side === 'left' ? '#fb923c' : '#38bdf8';
      ctx.fillRect(-bw / 2, topY, bw * Math.max(0, u.hp / u.maxHp), bh);
    }

    ctx.restore();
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
      const py = groundY + p.yOffset * s * 0.62;
      const dir = p.vx >= 0 ? 1 : -1;
      ctx.save();
      const tailGrad = ctx.createLinearGradient(px, py, px - dir * 24 * s, py);
      tailGrad.addColorStop(0, p.side === 'left' ? 'rgba(253, 224, 71, 0.95)' : 'rgba(186, 230, 253, 0.95)');
      tailGrad.addColorStop(1, 'rgba(255, 255, 255, 0)');
      ctx.strokeStyle = tailGrad;
      ctx.lineWidth = 6 * s;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(px, py);
      ctx.lineTo(px - dir * 24 * s, py);
      ctx.stroke();

      ctx.fillStyle = p.side === 'left' ? '#f97316' : '#0284c7';
      ctx.beginPath();
      ctx.arc(px, py, 6.5 * s, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#fffbeb';
      ctx.beginPath();
      ctx.arc(px + dir * 1.5 * s, py - 1 * s, 3 * s, 0, Math.PI * 2);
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
        const startX = targetX + (m.side === 'left' ? -120 : 120);
        const startY = -36;
        const curX = startX + (targetX - startX) * t;
        const curY = startY + (groundY - startY) * t;

        // 地面落点预警光圈
        ctx.save();
        ctx.strokeStyle = 'rgba(239, 68, 68, 0.72)';
        ctx.fillStyle = 'rgba(251, 146, 60, 0.2)';
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        ctx.ellipse(targetX, groundY + 6, 36 * t + 10, 11 * t + 4, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.restore();

        // 炽热火焰拖尾 + 熔岩陨石块
        ctx.save();
        const grad = ctx.createLinearGradient(curX, curY, startX, startY);
        grad.addColorStop(0, 'rgba(254, 240, 138, 0.98)');
        grad.addColorStop(0.35, 'rgba(249, 115, 22, 0.85)');
        grad.addColorStop(1, 'rgba(220, 38, 38, 0)');
        ctx.strokeStyle = grad;
        ctx.lineWidth = 18;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(curX, curY);
        ctx.lineTo(curX - (targetX - startX) * 0.42, curY - (groundY - startY) * 0.42);
        ctx.stroke();

        ctx.fillStyle = '#451a03';
        ctx.beginPath();
        ctx.arc(curX, curY, 15, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#ea580c';
        ctx.beginPath();
        ctx.arc(curX + 2, curY + 2, 10, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#fef08a';
        ctx.beginPath();
        ctx.arc(curX + 4, curY + 3, 5.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      } else {
        // 落地冲击波 + 爆炸火团
        const bt = (m.progress - 0.75) / 0.6;
        const alpha = Math.max(0, 1 - bt);
        const r = 24 + bt * Math.min(110, cssH * 0.5);
        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.strokeStyle = '#fb923c';
        ctx.lineWidth = 7 * (1 - bt * 0.55);
        ctx.beginPath();
        ctx.ellipse(targetX, groundY + 6, r, r * 0.34, 0, 0, Math.PI * 2);
        ctx.stroke();
        const blast = ctx.createRadialGradient(targetX, groundY, 4, targetX, groundY, r * 0.65);
        blast.addColorStop(0, 'rgba(254, 249, 195, 0.95)');
        blast.addColorStop(0.55, 'rgba(249, 115, 22, 0.6)');
        blast.addColorStop(1, 'rgba(220, 38, 38, 0)');
        ctx.fillStyle = blast;
        ctx.beginPath();
        ctx.arc(targetX, groundY + 2, r * 0.65, Math.PI, 0);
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
      ctx.font = `900 ${c.big ? 18 : 14}px "PingFang SC", "Microsoft YaHei", sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const cx = Math.max(60, Math.min(WORLD_WIDTH * scaleX - 60, c.x * scaleX));
      const cy = Math.max(24, c.yNorm * cssH);
      ctx.lineWidth = 4.5;
      ctx.strokeStyle = '#3b2012';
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
