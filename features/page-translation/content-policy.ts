// 正文节点规则
export const prunedContentRules = [
  'script', 'style', 'noscript', 'template', 'meta', 'link', 'svg', 'img', 'wbr',
  '[hidden]', '.sr-only', '.visually-hidden',
  '[data-wuji-page-preview]', '[data-wuji-page-translation]', 'wuji-selection',
];

export const skippedBoundarySelector = 'pre, math, .katex, .MathJax, mjx-container, [role="math"]';
export const controlBoundarySelector = 'button, input, select, textarea, [role="button"], [role="menuitem"], [role="tab"]';
export const excludedBoundaryRules = [
  'input', 'textarea', 'select', '[contenteditable]:not([contenteditable="false"])',
];
export const atomicTagSelector = 'code, kbd, samp';
export const readonlyContentSelector = '[translate="no"], .notranslate';
export const atomicContentSelector = `${atomicTagSelector}, ${readonlyContentSelector}`;
export const inlineContentSelector = 'a, b, strong, i, em, u, s, mark, small, sub, sup, abbr, q, cite, del, ins, span';
export const proseContentSelector = `${inlineContentSelector}, ${atomicContentSelector}`;
export const cloneableInlineSelector = `${inlineContentSelector}, ${atomicTagSelector}`;
export const contentExclusionRules = [...prunedContentRules, ...excludedBoundaryRules];

const prunedSelector = prunedContentRules.join(', ');
const boundarySelector = `${skippedBoundarySelector}, ${controlBoundarySelector}, br, hr, table, thead, tbody, tfoot, tr, td, th, [contenteditable]:not([contenteditable="false"])`;

export type ContentRole = 'prune' | 'boundary' | 'atom' | 'inline' | 'transparent';

function isVisuallyClipped(style: CSSStyleDeclaration): boolean {
  if (style.position !== 'absolute' && style.position !== 'fixed') return false;
  const clip = /^rect\(\s*(-?[\d.]+)px[,\s]+(-?[\d.]+)px[,\s]+(-?[\d.]+)px[,\s]+(-?[\d.]+)px\s*\)$/u.exec(style.clip);
  if (clip && (Number(clip[1]) >= Number(clip[3]) || Number(clip[4]) >= Number(clip[2]))) return true;
  return style.overflow === 'hidden' && Number.parseFloat(style.width) <= 1 && Number.parseFloat(style.height) <= 1;
}

export function isVisibleContentStyle(style?: CSSStyleDeclaration): boolean {
  return style?.display !== 'none' && style?.opacity !== '0' && style?.visibility !== 'hidden'
    && style?.visibility !== 'collapse' && !(style && isVisuallyClipped(style));
}

// 单节点分类
export function classifyElement(element: Element, style?: CSSStyleDeclaration): ContentRole {
  if (element.matches(prunedSelector)) return 'prune';
  const computedStyle = style ?? element.ownerDocument.defaultView?.getComputedStyle(element);
  if (!isVisibleContentStyle(computedStyle)) return 'prune';
  if (element.matches(boundarySelector)) return 'boundary';
  if (element.matches(atomicContentSelector)) return 'atom';
  if (element.matches(inlineContentSelector)) return 'inline';
  return 'transparent';
}

// 局部根检查祖先
export function createVisibilityCheck(document: Document, cacheResults = true) {
  const cache = new WeakMap<Element, boolean>();
  const view = document.defaultView;

  return function isVisible(element: Element): boolean {
    const cached = cache.get(element);
    if (cached !== undefined) return cached;
    const visible = isVisibleContentStyle(view?.getComputedStyle(element))
      && (!element.parentElement || isVisible(element.parentElement));
    if (cacheResults) cache.set(element, visible);
    return visible;
  };
}
