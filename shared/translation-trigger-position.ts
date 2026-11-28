// 翻译圆点的共用定位
export function getTranslationTriggerPosition(rect: DOMRectReadOnly, reversed = false) {
  const edge = Math.min(26, window.innerWidth / 2);
  return {
    x: Math.max(edge, Math.min(reversed ? rect.left - 6 : rect.right + 6, window.innerWidth - edge)),
    y: Math.max(3, Math.min(rect.bottom + 8, window.innerHeight - 3)),
  };
}
