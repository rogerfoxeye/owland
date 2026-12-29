import type { QuizQuestion } from '../../api/client';

export const practiceSubjects = [
  ['math_practice', '数学', '÷', '去括号'],
  ['english_vocab', '单词侏罗纪', '🦖', '4选1恐龙对推'],
  ['english_grammar', '英语语法', 'S+V', '语法练习'],
] as const;

interface PracticeAttempt {
  unit?: string;
  label: string;
  correct: boolean;
}

function storageKey(userId: number, subject: string): string {
  return 'owland.practice.v1.' + userId + '.' + subject;
}

export function readPractice(userId: number | undefined, subject: string): PracticeAttempt[] {
  if (userId === undefined) return [];
  try {
    const items = JSON.parse(localStorage.getItem(storageKey(userId, subject)) ?? '[]');
    if (!Array.isArray(items)) return [];
    return items.filter((r) => r && typeof r.label === 'string' && typeof r.correct === 'boolean').slice(0, 40);
  } catch {
    return [];
  }
}

export function recordPractice(userId: number, q: QuizQuestion, correct: boolean): void {
  const entry = practiceSubjects.find(([id]) => id === q.subject);
  if (!entry) return;
  const label = q.unitName || q.unitLabel || q.knowledgeTag || entry[3];
  const attempts = [{ unit: q.unitId, label, correct }, ...readPractice(userId, q.subject)];
  try {
    localStorage.setItem(storageKey(userId, q.subject), JSON.stringify(attempts.slice(0, 40)));
  } catch {
    // 禁用本地存储时，答题和服务端进度仍可正常使用。
  }
}

export function recordPracticeBatch(
  userId: number,
  subject: string,
  unit: string,
  label: string,
  outcomes: readonly { readonly correct: boolean }[],
): void {
  if (outcomes.length === 0) return;
  const recent = outcomes.slice(-20).reverse().map((o) => ({ unit, label, correct: o.correct }));
  const attempts = [...recent, ...readPractice(userId, subject)];
  try {
    localStorage.setItem(storageKey(userId, subject), JSON.stringify(attempts.slice(0, 40)));
  } catch {
    // ignore storage errors
  }
}
