const clockPattern = /(?<![\d:])\d{1,4}:[0-5]\d:[0-5]\d(?![\d:])/gu;
const timerContext = /\b(?:ends?\s+in|time\s+(?:left|remaining)|countdown|expires?\s+in|remaining\s+time)\b|倒计时|剩余时间|距.{0,12}(?:结束|开始)/iu;

export function findClock(text: string) {
  const matches = [...text.matchAll(clockPattern)];
  if (matches.length !== 1) return;
  const { 0: value, index } = matches[0]!;
  const [hours, minutes, seconds] = value.split(':').map(Number);
  return { value, index, seconds: hours! * 3600 + minutes! * 60 + seconds! };
}

export function hasTimerContext(text: string): boolean {
  return timerContext.test(text);
}

export function isCountdownStep(previous: number, current: number, elapsedMs: number): boolean {
  const delta = previous - current;
  return elapsedMs > 0 && delta > 0 && Math.abs(delta - elapsedMs / 1000) <= 1;
}
