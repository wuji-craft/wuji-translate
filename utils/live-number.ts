// 动态数值
const numberPattern = /(?<![\d:])\d{1,4}:[0-5]\d:[0-5]\d(?![\d:])|(?<!\p{N})\p{Nd}+(?:[.,]\p{Nd}+)*(?:[ \t]?[％%])?(?!\p{N})/gu;
const durationPart = /\d+\s*(d|h|m|s|天|小时|分钟|秒)\s*/giy;
const durationOrder: Record<string, number> = { d: 0, 天: 0, h: 1, 小时: 1, m: 2, 分钟: 2, s: 3, 秒: 3 };

export interface NumberSlot {
  value: string;
  index: number;
}

export function findNumberSlots(text: string): NumberSlot[] {
  return [...text.matchAll(numberPattern)].map(({ 0: value, index }) => ({ value, index }));
}

export function isStandaloneDuration(text: string): boolean {
  const value = text.trim();
  let end = 0;
  let count = 0;
  let previous = -1;
  for (const match of value.matchAll(durationPart)) {
    const order = durationOrder[match[1]!.toLowerCase()]!;
    if (order <= previous) return false;
    previous = order;
    end = match.index + match[0].length;
    count++;
  }
  return count >= 2 && end === value.length;
}
