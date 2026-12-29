/**
 * 《单词侏罗纪》2D 横版对推核心引擎
 * - 兵种阶位：连对 1~2 剑龙 -> 连对 3~4 三角龙 -> 连对 5~6 翼龙(远程飞行) -> 连对 7+ 霸王龙(范围重击)
 * - 三大技能：陨石(群体伤害) / 护盾(守护龙巢+回血击退) / 增援(立刻召唤援军小队)
 * - 后 45 秒触发「双倍成长 · 词意突破」加速战局高潮
 * - 完整支持单人冒险(3 档 AI 难度)与双人同屏对战
 */

import type { VocabRoomActionEvent, VocabRoomSideSnap, VocabRoomTickSnap } from '../../api/client';
import type { DinoTier, JurassicSkillId } from './VocabBattleAudio';

export type BattleSide = 'left' | 'right';
export type BattleMode = 'solo' | 'room';
export type AiDifficulty = 'easy' | 'normal' | 'hard';

export interface DinoSpeciesDef {
  readonly tier: DinoTier;
  readonly kind: 'stegosaurus' | 'triceratops' | 'pterodactyl' | 'trex';
  readonly name: string;
  readonly role: string;
  readonly minStreak: number;
  readonly hp: number;
  readonly atk: number;
  readonly speed: number; // world units/sec (world width = 1000)
  readonly range: number;
  readonly atkCooldown: number;
  readonly flying: boolean;
  readonly cleave: boolean;
  readonly scale: number;
}

export const DINO_SPECIES: readonly DinoSpeciesDef[] = [
  {
    tier: 1,
    kind: 'stegosaurus',
    name: '剑龙',
    role: '迅捷先锋',
    minStreak: 1,
    hp: 105,
    atk: 20,
    speed: 72,
    range: 42,
    atkCooldown: 0.92,
    flying: false,
    cleave: false,
    scale: 1.0,
  },
  {
    tier: 2,
    kind: 'triceratops',
    name: '三角龙',
    role: '重甲铁盾',
    minStreak: 3,
    hp: 220,
    atk: 31,
    speed: 56,
    range: 46,
    atkCooldown: 1.02,
    flying: false,
    cleave: false,
    scale: 1.16,
  },
  {
    tier: 3,
    kind: 'pterodactyl',
    name: '翼龙',
    role: '疾风空袭',
    minStreak: 5,
    hp: 148,
    atk: 37,
    speed: 96,
    range: 132,
    atkCooldown: 0.84,
    flying: true,
    cleave: false,
    scale: 1.12,
  },
  {
    tier: 4,
    kind: 'trex',
    name: '霸王龙',
    role: '终极霸主',
    minStreak: 7,
    hp: 365,
    atk: 60,
    speed: 50,
    range: 62,
    atkCooldown: 1.12,
    flying: false,
    cleave: true,
    scale: 1.44,
  },
] as const;

export function getDinoForStreak(streak: number): DinoSpeciesDef {
  if (streak >= 7) return DINO_SPECIES[3]!;
  if (streak >= 5) return DINO_SPECIES[2]!;
  if (streak >= 3) return DINO_SPECIES[1]!;
  return DINO_SPECIES[0]!;
}

export function getNextDinoGoal(streak: number): { nextName: string; remaining: number } | null {
  if (streak < 3) return { nextName: '三角龙', remaining: 3 - streak };
  if (streak < 5) return { nextName: '翼龙', remaining: 5 - streak };
  if (streak < 7) return { nextName: '霸王龙', remaining: 7 - streak };
  return null;
}

export interface DinoUnit {
  readonly id: number;
  readonly side: BattleSide;
  readonly species: DinoSpeciesDef;
  x: number;
  targetX?: number;
  laneOffset: number; // 垂直微小错位，让同路兵线层次清晰
  hp: number;
  maxHp: number;
  atk: number;
  atkTimer: number;
  walkPhase: number;
  attackAnim: number; // 0..1 攻击前冲动画
  hitFlash: number;   // 0..1 受击闪白
  spawnPop: number;   // 0..1 出生弹跳
  dead: boolean;
}

export interface BattleProjectile {
  readonly id: number;
  readonly side: BattleSide;
  x: number;
  yOffset: number;
  targetX: number;
  vx: number;
  damage: number;
  life: number;
}

export interface MeteorEffect {
  readonly id: number;
  readonly side: BattleSide;
  x: number;
  progress: number; // 0..1 下落阶段，>=1 爆炸波纹
  impacted: boolean;
}

export interface FloatingCallout {
  readonly id: number;
  x: number;
  yNorm: number; // 0..1
  text: string;
  color: string;
  big: boolean;
  life: number;
  maxLife: number;
}

export interface SideBattleState {
  readonly side: BattleSide;
  nestHp: number;
  readonly nestMaxHp: number;
  shieldHp: number;
  shieldTimer: number;
  nestHitFlash: number;
  energy: number;
  readonly maxEnergy: number;
  streak: number;
  maxStreak: number;
  answered: number;
  correct: number;
  summoned: number;
  skillsUsed: number;
}

export interface BattleEngineCallbacks {
  onSummon?: (side: BattleSide, species: DinoSpeciesDef) => void;
  onSkill?: (side: BattleSide, skill: JurassicSkillId) => void;
  onHit?: () => void;
  onDoubleGrowth?: () => void;
  onMatchEnd?: (winner: BattleSide | 'draw') => void;
}

export const WORLD_WIDTH = 1000;
export const LEFT_NEST_X = 76;
export const RIGHT_NEST_X = 924;
export const MATCH_DURATION_SEC = 120;
export const DOUBLE_GROWTH_AT_LEFT_SEC = 45;

export class VocabBattleEngine {
  public readonly mode: BattleMode;
  public readonly aiDifficulty: AiDifficulty;
  public readonly unitOrder: number;

  public left: SideBattleState;
  public right: SideBattleState;
  public units: DinoUnit[] = [];
  public projectiles: BattleProjectile[] = [];
  public meteors: MeteorEffect[] = [];
  public callouts: FloatingCallout[] = [];

  public timeLeftSec = MATCH_DURATION_SEC;
  public doubleGrowth = false;
  public elapsedSec = 0;
  public shakeTime = 0;
  public shakeMagnitude = 0;
  public finished = false;
  public winner: BattleSide | 'draw' | null = null;
  public bannerText = '';
  public bannerTimer = 0;

  private nextId = 1;
  private aiNextActionTimer = 2.4;
  private readonly callbacks: BattleEngineCallbacks;

  public constructor(
    mode: BattleMode,
    aiDifficulty: AiDifficulty,
    unitOrder: number,
    callbacks: BattleEngineCallbacks = {},
  ) {
    this.mode = mode;
    this.aiDifficulty = aiDifficulty;
    this.unitOrder = unitOrder;
    this.callbacks = callbacks;
    this.left = this.makeSideState('left');
    this.right = this.makeSideState('right');
    this.aiNextActionTimer = this.nextAiInterval() * 0.65;
    this.showBanner('答题召唤恐龙 · 攻破对方龙巢！', 3.0);
  }

  private makeSideState(side: BattleSide): SideBattleState {
    return {
      side,
      nestHp: 1000,
      nestMaxHp: 1000,
      shieldHp: 0,
      shieldTimer: 0,
      nestHitFlash: 0,
      energy: 0,
      maxEnergy: 100,
      streak: 0,
      maxStreak: 0,
      answered: 0,
      correct: 0,
      summoned: 0,
      skillsUsed: 0,
    };
  }

  public getSide(side: BattleSide): SideBattleState {
    return side === 'left' ? this.left : this.right;
  }

  public showBanner(text: string, durationSec = 2.6): void {
    this.bannerText = text;
    this.bannerTimer = durationSec;
  }

  public handleAnswer(side: BattleSide, isCorrect: boolean): DinoSpeciesDef | null {
    if (this.finished) return null;
    const st = this.getSide(side);
    st.answered += 1;

    if (!isCorrect) {
      st.streak = 0;
      return null;
    }

    st.correct += 1;
    st.streak += 1;
    if (st.streak > st.maxStreak) st.maxStreak = st.streak;

    const energyGain = this.doubleGrowth ? 32 : 22;
    st.energy = Math.min(st.maxEnergy, st.energy + energyGain);

    const species = getDinoForStreak(st.streak);
    this.spawnUnit(side, species, this.doubleGrowth ? 1.15 : 1.0);

    // 双倍成长阶段，连对 >= 3 额外派出一只迅捷剑龙护航
    if (this.doubleGrowth && st.streak >= 3) {
      this.spawnUnit(side, DINO_SPECIES[0]!, 1.0, 22);
    }

    this.callbacks.onSummon?.(side, species);
    return species;
  }

  public castSkill(side: BattleSide, skill: JurassicSkillId): boolean {
    if (this.finished) return false;
    const st = this.getSide(side);
    if (st.energy < st.maxEnergy) return false;

    st.energy = 0;
    st.skillsUsed += 1;
    const enemySide: BattleSide = side === 'left' ? 'right' : 'left';

    if (skill === 'meteor') {
      const enemyUnits = this.units.filter((u) => !u.dead && u.side === enemySide);
      const targets: number[] = [];
      if (enemyUnits.length > 0) {
        for (let i = 0; i < Math.min(4, enemyUnits.length); i++) {
          targets.push(enemyUnits[i]!.x);
        }
      }
      while (targets.length < 3) {
        const base = enemySide === 'right' ? 540 : 180;
        targets.push(base + targets.length * 115);
      }
      for (const tx of targets) {
        this.meteors.push({
          id: this.nextId++,
          side,
          x: Math.max(120, Math.min(880, tx)),
          progress: 0,
          impacted: false,
        });
      }
      this.addCallout(500, 0.24, '☄️ 陨石天降！', '#fb923c', true);
      this.triggerShake(0.45, 9);
    } else if (skill === 'shield') {
      st.shieldHp = 240;
      st.shieldTimer = 10.5;
      st.nestHp = Math.min(st.nestMaxHp, st.nestHp + 70);
      const nestX = side === 'left' ? LEFT_NEST_X : RIGHT_NEST_X;
      // 震退压到基地前的敌方恐龙
      for (const u of this.units) {
        if (!u.dead && u.side === enemySide && Math.abs(u.x - nestX) < 190) {
          u.x += side === 'left' ? 115 : -115;
          u.hitFlash = 1;
        }
      }
      this.addCallout(nestX + (side === 'left' ? 60 : -60), 0.34, '🛡️ 龙巢护盾 +70HP', '#38bdf8', true);
    } else if (skill === 'reinforce') {
      this.spawnUnit(side, DINO_SPECIES[1]!, 1.0, 0);
      this.spawnUnit(side, DINO_SPECIES[0]!, 1.0, 26);
      this.spawnUnit(side, DINO_SPECIES[0]!, 1.0, -24);
      if (this.doubleGrowth) {
        this.spawnUnit(side, DINO_SPECIES[2]!, 1.0, 12);
      }
      const nestX = side === 'left' ? LEFT_NEST_X + 70 : RIGHT_NEST_X - 70;
      this.addCallout(nestX, 0.3, '🦕 恐龙大军增援！', '#4ade80', true);
    }

    this.callbacks.onSkill?.(side, skill);
    return true;
  }

  private spawnUnit(side: BattleSide, species: DinoSpeciesDef, statScale = 1.0, xJitter = 0): void {
    const st = this.getSide(side);
    st.summoned += 1;
    const baseX = side === 'left' ? LEFT_NEST_X + 46 + xJitter : RIGHT_NEST_X - 46 - xJitter;
    const hp = Math.round(species.hp * statScale);
    const atk = Math.round(species.atk * statScale);
    const laneOffset = species.flying ? -72 - Math.random() * 18 : (Math.random() - 0.5) * 26;

    this.units.push({
      id: this.nextId++,
      side,
      species,
      x: Math.max(LEFT_NEST_X + 20, Math.min(RIGHT_NEST_X - 20, baseX)),
      laneOffset,
      hp,
      maxHp: hp,
      atk,
      atkTimer: 0.2,
      walkPhase: Math.random() * Math.PI * 2,
      attackAnim: 0,
      hitFlash: 0,
      spawnPop: 1,
      dead: false,
    });

    if (species.tier >= 3) {
      const label = species.tier === 4 ? `🦖 ${species.name}降临！` : `🦅 ${species.name}升空！`;
      const color = side === 'left' ? '#fb923c' : '#38bdf8';
      this.addCallout(baseX + (side === 'left' ? 45 : -45), 0.34, label, color, species.tier === 4);
      if (species.tier === 4) {
        this.triggerShake(0.25, 5);
      }
    }
  }

  public triggerShake(durationSec: number, magnitude: number): void {
    this.shakeTime = Math.max(this.shakeTime, durationSec);
    this.shakeMagnitude = Math.max(this.shakeMagnitude, magnitude);
  }

  private addCallout(x: number, yNorm: number, text: string, color: string, big = false): void {
    this.callouts.push({
      id: this.nextId++,
      x,
      yNorm,
      text,
      color,
      big,
      life: 0,
      maxLife: big ? 1.45 : 0.95,
    });
  }

  private nextAiInterval(): number {
    // 关卡越高，AI 稍快一点，但始终保证小学生可玩有胜算
    const unitScale = Math.max(0, Math.min(9, this.unitOrder > 0 ? this.unitOrder - 1 : 3)) * 0.06;
    const base =
      this.aiDifficulty === 'easy'
        ? 4.7
        : this.aiDifficulty === 'hard'
        ? 2.55
        : 3.45;
    const phaseFactor = this.doubleGrowth ? 0.85 : 1.0;
    const jitter = 0.85 + Math.random() * 0.32;
    return Math.max(1.65, (base - unitScale) * phaseFactor * jitter);
  }

  private updateAi(dt: number): void {
    if (this.mode !== 'solo' || this.finished) return;
    this.aiNextActionTimer -= dt;
    if (this.aiNextActionTimer > 0) return;

    this.aiNextActionTimer = this.nextAiInterval();
    const acc =
      this.aiDifficulty === 'easy'
        ? 0.72
        : this.aiDifficulty === 'hard'
        ? 0.9
        : 0.82;
    const correct = Math.random() < acc;
    this.handleAnswer('right', correct);

    // AI 能量满时择机释放技能
    if (this.right.energy >= this.right.maxEnergy) {
      const leftThreat = this.units.filter((u) => !u.dead && u.side === 'left' && u.x > 640).length;
      if (this.right.nestHp < 520 && this.right.shieldHp <= 0 && leftThreat >= 2) {
        this.castSkill('right', 'shield');
      } else if (this.units.filter((u) => !u.dead && u.side === 'left').length >= 3) {
        this.castSkill('right', 'meteor');
      } else {
        this.castSkill('right', 'reinforce');
      }
    }
  }

  public step(rawDt: number): void {
    if (this.finished) return;
    const dt = Math.min(0.05, Math.max(0, rawDt));
    this.elapsedSec += dt;

    if (this.shakeTime > 0) {
      this.shakeTime = Math.max(0, this.shakeTime - dt);
      if (this.shakeTime === 0) this.shakeMagnitude = 0;
    }
    if (this.bannerTimer > 0) {
      this.bannerTimer = Math.max(0, this.bannerTimer - dt);
    }

    // 倒计时与双倍成长
    this.timeLeftSec = Math.max(0, this.timeLeftSec - dt);
    if (!this.doubleGrowth && this.timeLeftSec <= DOUBLE_GROWTH_AT_LEFT_SEC) {
      this.doubleGrowth = true;
      this.showBanner('⚡ 双倍成长 · 词意突破！能量加速 + 援军护航', 4.0);
      this.callbacks.onDoubleGrowth?.();
    }

    // 护盾与龙巢闪光衰减
    for (const st of [this.left, this.right]) {
      if (st.shieldTimer > 0) {
        st.shieldTimer = Math.max(0, st.shieldTimer - dt);
        if (st.shieldTimer === 0) st.shieldHp = 0;
      }
      if (st.nestHitFlash > 0) {
        st.nestHitFlash = Math.max(0, st.nestHitFlash - dt * 4);
      }
    }

    this.updateAi(dt);
    this.updateUnits(dt);
    this.updateProjectiles(dt);
    this.updateMeteors(dt);
    this.updateCallouts(dt);

    // 清理阵亡单位
    if (this.units.some((u) => u.dead)) {
      this.units = this.units.filter((u) => !u.dead);
    }

    // 胜负判定
    if (this.left.nestHp <= 0 || this.right.nestHp <= 0) {
      this.finished = true;
      if (this.left.nestHp <= 0 && this.right.nestHp <= 0) {
        this.winner = 'draw';
      } else if (this.right.nestHp <= 0) {
        this.winner = 'left';
      } else {
        this.winner = 'right';
      }
      this.callbacks.onMatchEnd?.(this.winner);
    } else if (this.timeLeftSec <= 0) {
      this.finished = true;
      if (this.left.nestHp > this.right.nestHp) this.winner = 'left';
      else if (this.right.nestHp > this.left.nestHp) this.winner = 'right';
      else this.winner = 'draw';
      this.callbacks.onMatchEnd?.(this.winner);
    }
  }

  private damageNest(side: BattleSide, amount: number): void {
    const st = this.getSide(side);
    let dmg = amount;
    if (st.shieldHp > 0 && st.shieldTimer > 0) {
      const absorbed = Math.min(st.shieldHp, dmg);
      st.shieldHp -= absorbed;
      dmg -= absorbed;
      if (st.shieldHp <= 0) {
        st.shieldTimer = 0;
      }
    }
    if (dmg > 0) {
      st.nestHp = Math.max(0, st.nestHp - dmg);
      st.nestHitFlash = 1;
      const nx = side === 'left' ? LEFT_NEST_X + 18 : RIGHT_NEST_X - 18;
      this.addCallout(nx, 0.42, `-${dmg}`, '#f87171', dmg >= 50);
    } else {
      const nx = side === 'left' ? LEFT_NEST_X + 24 : RIGHT_NEST_X - 24;
      this.addCallout(nx, 0.42, '护盾吸收', '#38bdf8', false);
    }
  }

  private updateUnits(dt: number): void {
    for (const u of this.units) {
      if (u.dead) continue;
      if (u.hitFlash > 0) u.hitFlash = Math.max(0, u.hitFlash - dt * 5);
      if (u.attackAnim > 0) u.attackAnim = Math.max(0, u.attackAnim - dt * 3.8);
      if (u.spawnPop > 0) u.spawnPop = Math.max(0, u.spawnPop - dt * 4.5);
      if (u.atkTimer > 0) u.atkTimer = Math.max(0, u.atkTimer - dt);

      const dir = u.side === 'left' ? 1 : -1;
      const enemySide: BattleSide = u.side === 'left' ? 'right' : 'left';
      const enemyNestX = enemySide === 'right' ? RIGHT_NEST_X : LEFT_NEST_X;

      // 寻找射程内最近的敌人
      let nearestEnemy: DinoUnit | null = null;
      let nearestDist = Infinity;
      for (const other of this.units) {
        if (other.dead || other.side !== enemySide) continue;
        const delta = (other.x - u.x) * dir;
        if (delta >= -18 && delta <= u.species.range && Math.abs(delta) < nearestDist) {
          nearestDist = Math.abs(delta);
          nearestEnemy = other;
        }
      }

      const distToNest = (enemyNestX - u.x) * dir;
      const inNestRange = distToNest <= u.species.range + 16;

      if (nearestEnemy || inNestRange) {
        if (u.atkTimer <= 0) {
          u.atkTimer = u.species.atkCooldown;
          u.attackAnim = 1;
          if (u.species.flying) {
            // 翼龙发射空中光弹
            const targetX = nearestEnemy ? nearestEnemy.x : enemyNestX;
            this.projectiles.push({
              id: this.nextId++,
              side: u.side,
              x: u.x + dir * 20,
              yOffset: u.laneOffset,
              targetX,
              vx: dir * 360,
              damage: u.atk,
              life: 0.9,
            });
          } else if (nearestEnemy) {
            if (u.species.cleave) {
              // 霸王龙范围咬击
              let hitCount = 0;
              for (const other of this.units) {
                if (other.dead || other.side !== enemySide) continue;
                const d = (other.x - u.x) * dir;
                if (d >= -20 && d <= u.species.range + 28) {
                  this.damageUnit(other, u.atk, true);
                  hitCount++;
                }
              }
              if (hitCount > 0) this.callbacks.onHit?.();
            } else {
              this.damageUnit(nearestEnemy, u.atk, false);
              this.callbacks.onHit?.();
            }
          } else {
            this.damageNest(enemySide, u.atk);
            this.callbacks.onHit?.();
          }
        }
      } else {
        u.x += dir * u.species.speed * dt;
        u.walkPhase += dt * (u.species.flying ? 11 : 8.5);
      }
    }
  }

  private damageUnit(target: DinoUnit, amount: number, isHeavy: boolean): void {
    target.hp -= amount;
    target.hitFlash = 1;
    if (isHeavy || amount >= 45) {
      this.addCallout(target.x, target.species.flying ? 0.34 : 0.56, `-${amount}`, '#fde047', isHeavy);
    }
    if (target.hp <= 0) {
      target.dead = true;
    }
  }

  private updateProjectiles(dt: number): void {
    for (const p of this.projectiles) {
      p.x += p.vx * dt;
      p.life -= dt;
      const enemySide: BattleSide = p.side === 'left' ? 'right' : 'left';
      const enemyNestX = enemySide === 'right' ? RIGHT_NEST_X : LEFT_NEST_X;

      let hit = false;
      for (const u of this.units) {
        if (u.dead || u.side !== enemySide) continue;
        if (Math.abs(u.x - p.x) <= 26) {
          this.damageUnit(u, p.damage, false);
          hit = true;
          break;
        }
      }
      if (!hit && Math.abs(enemyNestX - p.x) <= 28) {
        this.damageNest(enemySide, p.damage);
        hit = true;
      }
      if (hit) {
        p.life = 0;
        this.callbacks.onHit?.();
      }
    }
    if (this.projectiles.some((p) => p.life <= 0)) {
      this.projectiles = this.projectiles.filter((p) => p.life > 0);
    }
  }

  private updateMeteors(dt: number): void {
    for (const m of this.meteors) {
      m.progress += dt * 2.1;
      if (!m.impacted && m.progress >= 0.72) {
        m.impacted = true;
        const enemySide: BattleSide = m.side === 'left' ? 'right' : 'left';
        for (const u of this.units) {
          if (u.dead || u.side !== enemySide) continue;
          if (Math.abs(u.x - m.x) <= 135) {
            this.damageUnit(u, 125, true);
          }
        }
        // 也对敌方龙巢造成少量溅射（如果在落点附近）
        const enemyNestX = enemySide === 'right' ? RIGHT_NEST_X : LEFT_NEST_X;
        if (Math.abs(enemyNestX - m.x) <= 125) {
          this.damageNest(enemySide, 55);
        }
      }
    }
    if (this.meteors.some((m) => m.progress >= 1.35)) {
      this.meteors = this.meteors.filter((m) => m.progress < 1.35);
    }
  }

  private updateCallouts(dt: number): void {
    for (const c of this.callouts) {
      c.life += dt;
      c.yNorm -= dt * 0.12;
    }
    if (this.callouts.some((c) => c.life >= c.maxLife)) {
      this.callouts = this.callouts.filter((c) => c.life < c.maxLife);
    }
  }

  // ==========================================================================
  // 联机开房间同步接口（服务端权威状态 + 客户端 60fps 平滑插值与特效）
  // ==========================================================================

  private speciesByKind(kind: string): DinoSpeciesDef {
    return DINO_SPECIES.find((s) => s.kind === kind) ?? DINO_SPECIES[0]!;
  }

  private applySideSnap(dst: SideBattleState, src: VocabRoomSideSnap, isInitial = false): void {
    if (!isInitial && src.nestHp < dst.nestHp) {
      const diff = dst.nestHp - src.nestHp;
      dst.nestHitFlash = 1;
      const nx = dst.side === 'left' ? LEFT_NEST_X + 18 : RIGHT_NEST_X - 18;
      this.addCallout(nx, 0.42, `-${diff}`, '#f87171', diff >= 50);
    }
    dst.nestHp = src.nestHp;
    dst.shieldHp = src.shieldHp;
    dst.shieldTimer = src.shieldTimer;
    dst.energy = src.energy;
    dst.streak = src.streak;
    dst.maxStreak = src.maxStreak;
    dst.answered = src.answered;
    dst.correct = src.correct;
    dst.summoned = src.summoned;
    dst.skillsUsed = src.skillsUsed;
  }

  public applyServerTick(snap: VocabRoomTickSnap, isInitial = false): void {
    this.timeLeftSec = snap.timeLeftSec;
    if (snap.doubleGrowth && !this.doubleGrowth) {
      this.doubleGrowth = true;
      this.showBanner('⚡ 双倍成长 · 词意突破！能量加速 + 援军护航', 4.0);
    }
    this.applySideSnap(this.left, snap.left, isInitial);
    this.applySideSnap(this.right, snap.right, isInitial);

    const existingMap = new Map<number, DinoUnit>();
    for (const u of this.units) existingMap.set(u.id, u);

    const nextUnits: DinoUnit[] = [];
    for (const su of snap.units) {
      const prev = existingMap.get(su.id);
      if (prev) {
        if (su.hp < prev.hp) {
          prev.hitFlash = 1;
          const dmg = prev.hp - su.hp;
          if (dmg >= 45) {
            this.addCallout(su.x, prev.species.flying ? 0.34 : 0.56, `-${dmg}`, '#fde047', true);
          }
        }
        prev.targetX = su.x;
        if (Math.abs(prev.x - su.x) > 120) {
          prev.x = su.x;
        }
        prev.hp = su.hp;
        prev.maxHp = su.maxHp;
        if (su.attacking && prev.attackAnim <= 0.05) {
          prev.attackAnim = 1;
          if (prev.species.flying) {
            const dir = prev.side === 'left' ? 1 : -1;
            this.projectiles.push({
              id: this.nextId++,
              side: prev.side,
              x: prev.x + dir * 20,
              yOffset: prev.laneOffset,
              targetX: prev.x + dir * 130,
              vx: dir * 360,
              damage: 0,
              life: 0.36,
            });
          }
        }
        if (su.hitFlash) prev.hitFlash = Math.max(prev.hitFlash, 0.8);
        nextUnits.push(prev);
      } else {
        const species = this.speciesByKind(su.kind);
        nextUnits.push({
          id: su.id,
          side: su.side,
          species,
          x: su.x,
          targetX: su.x,
          laneOffset: su.laneOffset,
          hp: su.hp,
          maxHp: su.maxHp,
          atk: species.atk,
          atkTimer: 0,
          walkPhase: (su.id * 1.3) % (Math.PI * 2),
          attackAnim: su.attacking ? 1 : 0,
          hitFlash: su.hitFlash ? 0.8 : 0,
          spawnPop: 1,
          dead: false,
        });
      }
    }
    this.units = nextUnits;
  }

  public applyServerAction(evt: VocabRoomActionEvent): void {
    if (evt.kind === 'double_growth') {
      if (!this.doubleGrowth) {
        this.doubleGrowth = true;
        this.showBanner('⚡ 双倍成长 · 词意突破！能量加速 + 援军护航', 4.0);
        this.callbacks.onDoubleGrowth?.();
      }
      return;
    }
    if (evt.kind === 'answer' && evt.correct && evt.dinoKind) {
      const species = this.speciesByKind(evt.dinoKind);
      this.callbacks.onSummon?.(evt.side, species);
      if (species.tier >= 3) {
        const baseX = evt.side === 'left' ? LEFT_NEST_X + 90 : RIGHT_NEST_X - 90;
        const label = species.tier === 4 ? `🦖 ${species.name}降临！` : `🦅 ${species.name}升空！`;
        const color = evt.side === 'left' ? '#fb923c' : '#38bdf8';
        this.addCallout(baseX, 0.34, label, color, species.tier === 4);
        if (species.tier === 4) this.triggerShake(0.25, 5);
      }
      return;
    }
    if (evt.kind === 'skill' && evt.skill) {
      this.callbacks.onSkill?.(evt.side, evt.skill);
      if (evt.skill === 'meteor') {
        const targets = evt.targets && evt.targets.length > 0 ? evt.targets : [340, 500, 660];
        for (const tx of targets) {
          this.meteors.push({
            id: this.nextId++,
            side: evt.side,
            x: tx,
            progress: 0,
            impacted: true, // 伤害由服务端权威结算，前端仅播特效
          });
        }
        this.addCallout(500, 0.24, '☄️ 陨石天降！', '#fb923c', true);
        this.triggerShake(0.45, 9);
      } else if (evt.skill === 'shield') {
        const nx = evt.side === 'left' ? LEFT_NEST_X + 60 : RIGHT_NEST_X - 60;
        this.addCallout(nx, 0.34, '🛡️ 龙巢护盾 +70HP', '#38bdf8', true);
      } else if (evt.skill === 'reinforce') {
        const nx = evt.side === 'left' ? LEFT_NEST_X + 70 : RIGHT_NEST_X - 70;
        this.addCallout(nx, 0.3, '🦕 恐龙大军增援！', '#4ade80', true);
      }
    }
  }

  public stepVisualOnly(rawDt: number): void {
    if (this.finished) return;
    const dt = Math.min(0.05, Math.max(0, rawDt));
    this.elapsedSec += dt;

    if (this.shakeTime > 0) {
      this.shakeTime = Math.max(0, this.shakeTime - dt);
      if (this.shakeTime === 0) this.shakeMagnitude = 0;
    }
    if (this.bannerTimer > 0) {
      this.bannerTimer = Math.max(0, this.bannerTimer - dt);
    }
    for (const st of [this.left, this.right]) {
      if (st.nestHitFlash > 0) st.nestHitFlash = Math.max(0, st.nestHitFlash - dt * 4);
    }

    const lerpAlpha = Math.min(1, dt * 12);
    for (const u of this.units) {
      if (u.hitFlash > 0) u.hitFlash = Math.max(0, u.hitFlash - dt * 4.5);
      if (u.attackAnim > 0) u.attackAnim = Math.max(0, u.attackAnim - dt * 3.8);
      if (u.spawnPop > 0) u.spawnPop = Math.max(0, u.spawnPop - dt * 4.5);
      if (u.targetX !== undefined) {
        u.x += (u.targetX - u.x) * lerpAlpha;
      }
      u.walkPhase += dt * (u.species.flying ? 11 : 8.5);
    }

    // 客户端装饰性风弹与陨石动画
    for (const p of this.projectiles) {
      p.x += p.vx * dt;
      p.life -= dt;
    }
    if (this.projectiles.some((p) => p.life <= 0)) {
      this.projectiles = this.projectiles.filter((p) => p.life > 0);
    }
    for (const m of this.meteors) {
      m.progress += dt * 2.1;
    }
    if (this.meteors.some((m) => m.progress >= 1.35)) {
      this.meteors = this.meteors.filter((m) => m.progress < 1.35);
    }
    this.updateCallouts(dt);
  }

  public forceFinish(winner: BattleSide | 'draw'): void {
    this.finished = true;
    this.winner = winner;
  }
}
