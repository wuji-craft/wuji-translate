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
export const inlineContentSelector = 'a, b, strong, i, em, u, s, mark, small, sub, sup, abbr, q, cite, del, ins, span, time, dfn, var, bdi, bdo, data';
export const proseContentSelector = `${inlineContentSelector}, ${atomicContentSelector}`;
export const cloneableInlineSelector = `${inlineContentSelector}, ${atomicTagSelector}`;
export const contentExclusionRules = [...prunedContentRules, ...excludedBoundaryRules];

const prunedSelector = prunedContentRules.join(', ');
const boundarySelector = `${skippedBoundarySelector}, ${controlBoundarySelector}, br, hr, table, thead, tbody, tfoot, tr, td, th, [contenteditable]:not([contenteditable="false"])`;

export type ContentRole = 'prune' | 'boundary' | 'atom' | 'ornament' | 'inline' | 'transparent';

export const inlineDisplays = new Set(['ruby', 'ruby-base', 'ruby-text', 'inline', 'inline flow', 'contents', 'inline-block', 'inline flow-root', 'inline-flex', 'inline flex', 'inline-grid', 'inline grid']);
const ornamentBlockers = `${skippedBoundarySelector}, ${excludedBoundaryRules.join(', ')}, ${readonlyContentSelector}, br, hr, table, details, summary, iframe, video, audio, canvas, object, form, dialog, [role="dialog"], [role="alertdialog"], [popover], slot`;
const proseContext = 'p, li, blockquote, dd, figcaption, [role="paragraph"], [role="listitem"], sup, sub';

function compactOrnamentText(element: Element): string | undefined {
  let visited = 0;
  let text = '';
  function walk(parent: Element): boolean {
    for (const node of parent.childNodes) {
      if (++visited > 32) return false;
      if (node instanceof Text) {
        text += node.data.replace(/\s/gu, '');
        if (text.length > 8 || /\p{L}/u.test(text)) return false;
      } else if (node instanceof Element) {
        if (node.matches(prunedSelector) || !isVisibleContentStyle(node.ownerDocument.defaultView?.getComputedStyle(node))) continue;
        if (node.matches(`${ornamentBlockers}, ${controlBoundarySelector}`) || node.shadowRoot || node.assignedSlot || !walk(node)) return false;
      }
    }
    return true;
  }
  return walk(element) ? text : undefined;
}

// 限定行内附属控件
export function isInlineOrnament(element: Element, style?: CSSStyleDeclaration): boolean {
  if (!(element instanceof HTMLElement) || element.shadowRoot || element.assignedSlot
    || element.matches(ornamentBlockers)) return false;
  const computed = style ?? element.ownerDocument.defaultView?.getComputedStyle(element);
  if (!computed || !isVisibleContentStyle(computed) || !inlineDisplays.has(computed.display)
    || computed.cssFloat !== 'none' || !['static', 'relative'].includes(computed.position)) return false;
  const control = element.matches('button, [role="button"]');
  if (element.matches('[role="menuitem"], [role="tab"]')
    || element.closest('nav, [role="navigation"], [role="toolbar"], [role="menu"], [role="tablist"]')) return false;
  if (!control && (element.matches(`${inlineContentSelector}, [role], [tabindex], [onclick]`)
    || !['inline-block', 'inline flow-root', 'inline-flex', 'inline flex', 'inline-grid', 'inline grid'].includes(computed.display))) return false;
  const text = compactOrnamentText(element);
  if (text === undefined) return false;
  const rect = element.getBoundingClientRect();
  const limit = (parseFloat(computed.fontSize) || 16) * 3;
  if (rect.width > limit || rect.height > limit) return false;
  if (!control) return text === '';
  return text === '' || (!!element.closest(proseContext) && /^[\p{N}\p{P}\p{S}]+$/u.test(text));
}

export function isTrailingInlineAttachment(element: Element): boolean {
  if (isInlineOrnament(element)) return true;
  if (!element.matches('sup, [role="doc-noteref"], a[rel~="footnote"]')) return false;
  const style = element.ownerDocument.defaultView?.getComputedStyle(element);
  if (!style || !isVisibleContentStyle(style) || !inlineDisplays.has(style.display)
    || style.cssFloat !== 'none' || !['static', 'relative'].includes(style.position)) return false;
  const text = compactOrnamentText(element);
  return text !== undefined && /^[\d\[\]()＊*†‡§¶]+$/u.test(text);
}

// 保留句末附属标记
export function afterInlineAttachments(node: ChildNode, canSkip: (element: Element) => boolean = () => true): ChildNode {
  let after = node;
  for (;;) {
    let next = after.nextSibling;
    while (next instanceof Text && !next.data.trim()) next = next.nextSibling;
    if (!(next instanceof Element) || !canSkip(next) || !isTrailingInlineAttachment(next)) return after;
    after = next;
  }
}

function isVisuallyClipped(style: CSSStyleDeclaration): boolean {
  if (style.position !== 'absolute' && style.position !== 'fixed') return false;
  const clip = /^rect\(\s*(-?[\d.]+)px[,\s]+(-?[\d.]+)px[,\s]+(-?[\d.]+)px[,\s]+(-?[\d.]+)px\s*\)$/u.exec(style.clip);
  if (clip && (Number(clip[1]) >= Number(clip[3]) || Number(clip[4]) >= Number(clip[2]))) return true;
  return style.overflow === 'hidden' && Number.parseFloat(style.width) <= 1 && Number.parseFloat(style.height) <= 1;
}

export function isVisibleContentStyle(style?: CSSStyleDeclaration): boolean {
  return style?.display !== 'none' && style?.opacity !== '0' && style?.visibility !== 'hidden'
    && style?.visibility !== 'collapse' && style?.contentVisibility !== 'hidden' && !(style && isVisuallyClipped(style));
}

// 单节点分类
export function classifyElement(element: Element, style?: CSSStyleDeclaration): ContentRole {
  if (element.matches(prunedSelector)) return 'prune';
  const computedStyle = style ?? element.ownerDocument.defaultView?.getComputedStyle(element);
  if (!isVisibleContentStyle(computedStyle)) return 'prune';
  if (isInlineOrnament(element, computedStyle)) return 'ornament';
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
