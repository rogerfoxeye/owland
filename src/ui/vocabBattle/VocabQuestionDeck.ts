/**
 * 《单词侏罗纪》纯 4 选 1 本地快速出题器（无任何默写/拼写输入）
 * - 支持：看英选中（en_to_zh）、看中选英（zh_to_en）、混合模式（mixed）
 * - 优先同词性、同单元干扰项，并确保 4 个选项文本完全去重
 * - 局内答错的词会在 3~4 题后自动复现，同时沉淀到战后错词复盘与艾宾浩斯同步队列
 */

import type { VocabBattleWordOutcome, VocabWordItem } from '../../api/client';

export type VocabPromptMode = 'en_to_zh' | 'zh_to_en' | 'mixed';

export interface JurassicChoiceQuestion {
  readonly id: string;
  readonly word: VocabWordItem;
  readonly direction: 'en_to_zh' | 'zh_to_en';
  readonly promptHint: string;
  readonly promptMain: string;
  readonly promptSub: string;
  readonly options: readonly string[];
  readonly correctIndex: number;
  readonly issuedAtMs: number;
}

function shuffleArray<T>(items: T[]): T[] {
  const arr = items.slice();
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const tmp = arr[i]!;
    arr[i] = arr[j]!;
    arr[j] = tmp;
  }
  return arr;
}

function normalizeOptionKey(text: string): string {
  return text.trim().toLowerCase().replace(/\s+/g, ' ');
}

export class VocabQuestionDeck {
  private readonly primaryWords: readonly VocabWordItem[];
  private readonly allPool: readonly VocabWordItem[];
  private readonly mode: VocabPromptMode;

  private queue: VocabWordItem[] = [];
  private retrySchedule: Array<{ word: VocabWordItem; countdown: number }> = [];
  private recentWordIds: string[] = [];
  private seq = 0;

  private readonly outcomes: VocabBattleWordOutcome[] = [];
  private readonly wrongWordMap = new Map<string, VocabWordItem>();

  public constructor(
    words: readonly VocabWordItem[],
    distractors: readonly VocabWordItem[],
    mode: VocabPromptMode,
    shuffleInitial = false,
  ) {
    this.primaryWords = words.length > 0 ? words : distractors;
    const mergedMap = new Map<string, VocabWordItem>();
    for (const w of words) mergedMap.set(w.id, w);
    for (const w of distractors) mergedMap.set(w.id, w);
    this.allPool = Array.from(mergedMap.values());
    this.mode = mode;
    this.refillQueue(shuffleInitial);
  }

  private refillQueue(doShuffle: boolean): void {
    const nextBatch = doShuffle ? shuffleArray([...this.primaryWords]) : [...this.primaryWords];
    this.queue.push(...nextBatch);
  }

  public nextQuestion(): JurassicChoiceQuestion | null {
    if (this.primaryWords.length === 0) return null;

    // 1. 先推进局内错词复现倒计时
    let target: VocabWordItem | null = null;
    for (let i = 0; i < this.retrySchedule.length; i++) {
      const entry = this.retrySchedule[i]!;
      entry.countdown -= 1;
      if (entry.countdown <= 0 && !target) {
        target = entry.word;
        this.retrySchedule.splice(i, 1);
        i--;
      }
    }

    // 2. 否则从主队列抽取，尽量避开最近 2 题刚考过的词
    if (!target) {
      if (this.queue.length === 0) {
        this.refillQueue(true);
      }
      let pickIdx = 0;
      for (let i = 0; i < Math.min(this.queue.length, 6); i++) {
        if (!this.recentWordIds.includes(this.queue[i]!.id)) {
          pickIdx = i;
          break;
        }
      }
      target = this.queue.splice(pickIdx, 1)[0] ?? this.primaryWords[0]!;
    }

    this.recentWordIds.push(target.id);
    if (this.recentWordIds.length > 3) {
      this.recentWordIds.shift();
    }

    const direction: 'en_to_zh' | 'zh_to_en' =
      this.mode === 'mixed'
        ? this.seq % 2 === 0
          ? 'en_to_zh'
          : 'zh_to_en'
        : this.mode;
    this.seq += 1;

    const correctText = direction === 'en_to_zh' ? target.zh : target.word;
    const usedKeys = new Set<string>([normalizeOptionKey(correctText)]);
    const distractorsText: string[] = [];

    const tryAddFrom = (candidates: VocabWordItem[]): void => {
      for (const cand of candidates) {
        if (distractorsText.length >= 3) break;
        if (cand.id === target!.id) continue;
        const text = direction === 'en_to_zh' ? cand.zh : cand.word;
        const key = normalizeOptionKey(text);
        if (!key || usedKeys.has(key)) continue;
        usedKeys.add(key);
        distractorsText.push(text);
      }
    };

    // 优先级 1：同词性 + 同单元
    const samePosAndUnit = shuffleArray(
      this.allPool.filter(
        (w) => w.id !== target!.id && w.pos && target!.pos && w.pos === target!.pos && w.unitOrder === target!.unitOrder,
      ),
    );
    tryAddFrom(samePosAndUnit);

    // 优先级 2：同单元
    if (distractorsText.length < 3) {
      const sameUnit = shuffleArray(
        this.allPool.filter((w) => w.id !== target!.id && w.unitOrder === target!.unitOrder),
      );
      tryAddFrom(sameUnit);
    }

    // 优先级 3：同词性跨单元
    if (distractorsText.length < 3 && target.pos) {
      const samePos = shuffleArray(
        this.allPool.filter((w) => w.id !== target!.id && w.pos === target!.pos),
      );
      tryAddFrom(samePos);
    }

    // 优先级 4：全词池兜底
    if (distractorsText.length < 3) {
      tryAddFrom(shuffleArray([...this.allPool]));
    }

    // 极端兜底（理论上 1000 词池永远不会走到这里）
    while (distractorsText.length < 3) {
      const fallback = direction === 'en_to_zh' ? `选项 ${distractorsText.length + 2}` : `word${distractorsText.length + 2}`;
      distractorsText.push(fallback);
    }

    const rawOptions = [
      { text: correctText, isCorrect: true },
      ...distractorsText.slice(0, 3).map((text) => ({ text, isCorrect: false })),
    ];
    const shuffled = shuffleArray(rawOptions);
    const correctIndex = shuffled.findIndex((o) => o.isCorrect);

    return {
      id: `vq_${this.seq}_${target.id}`,
      word: target,
      direction,
      promptHint: direction === 'en_to_zh' ? '看英文，选中文' : '看中文，选英文',
      promptMain: direction === 'en_to_zh' ? target.word : target.zh,
      promptSub:
        direction === 'en_to_zh'
          ? [target.phonetic, target.pos].filter(Boolean).join(' · ')
          : target.pos
          ? `词性提示：${target.pos}`
          : '',
      options: shuffled.map((o) => o.text),
      correctIndex: Math.max(0, correctIndex),
      issuedAtMs: Date.now(),
    };
  }

  public recordAnswer(q: JurassicChoiceQuestion, correct: boolean): void {
    const elapsedMs = Math.max(100, Date.now() - q.issuedAtMs);
    this.outcomes.push({
      wordId: q.word.id,
      correct,
      elapsedMs,
    });
    if (!correct) {
      this.wrongWordMap.set(q.word.id, q.word);
      const alreadyQueued = this.retrySchedule.some((r) => r.word.id === q.word.id);
      if (!alreadyQueued) {
        this.retrySchedule.push({
          word: q.word,
          countdown: 3 + Math.floor(Math.random() * 2),
        });
      }
    }
  }

  public getOutcomes(): readonly VocabBattleWordOutcome[] {
    return this.outcomes;
  }

  public getWrongWords(): readonly VocabWordItem[] {
    return Array.from(this.wrongWordMap.values());
  }
}
