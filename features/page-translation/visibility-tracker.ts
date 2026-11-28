// 显隐状态跟踪器
export function createVisibilityTracker(
  canScanNow: (root: Element) => boolean,
  onReveal: (root: Element) => void,
) {
  const hiddenRoots = new WeakSet<Element>();
  const pending = new Set<Element>();

  return {
    rememberHidden(root: Element) {
      hiddenRoots.add(root);
    },
    markChanged(root: Element) {
      if (!hiddenRoots.has(root)) return false;
      pending.add(root);
      return true;
    },
    flush() {
      for (const root of pending) {
        if (!root.isConnected || !canScanNow(root)) continue;
        hiddenRoots.delete(root);
        onReveal(root);
      }
      pending.clear();
    },
    clear() {
      pending.clear();
    },
  };
}
