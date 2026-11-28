// 渲染翻译
import { hasOtherTranslation, pageTranslationRenderedEvent, translationSourcesOverlap, type PageBatchTranslation, type TranslationSourceRange } from '@/shared/page-batch';
import type { DisplayMode } from '@/shared/settings.types';
import { readSourceTypography } from '@/utils/source-typography';
import type { SegmentInline, SegmentSource, TranslationSegment } from './segments';
import { readLiveValues } from './live-timer';
import { classifyElement, cloneableInlineSelector, createVisibilityCheck } from './content-policy';

export type ApplySkipReason = 'unchanged' | 'stale' | 'layout' | 'inlineOrder';

export interface PageSegmentBlock {
  reason: 'stale' | 'sourceCoverage' | 'partialSource' | 'complexContent' | 'unsupportedRoot'
    | 'unsafeAncestor' | 'rootLayout' | 'parentLayout';
  detail?: string;
  evidence?: {
    element?: Element;
    condition?: 'depth' | 'nodes' | 'wrapper' | 'break' | 'ancestor' | 'position' | 'parent';
    constraints?: string[];
    actual?: number;
    limit?: number;
  };
}

interface Placement {
  container: Element;
  before: Node | null;
  style: CSSStyleDeclaration;
  mode: 'inline' | 'block' | 'break';
  originalParagraph?: Element;
}

interface LineRange {
  first: ChildNode;
  before: ChildNode | null;
}

interface TextChange {
  node: Text;
  parent: Element | null;
  before: string;
  after: string;
}

interface HiddenTimer {
  owner: HTMLElement;
  display: string;
  priority: string;
}

type Edit = { element: HTMLElement; segment: TranslationSegment; valueNodes?: Map<number, HTMLElement>; visibleDisplay?: string; hidden?: HiddenTimer; dimmedOriginal?: Element }
  | { texts: TextChange[]; segment: TranslationSegment };

interface InlineLayout {
  slots: string[];
  markers: { token: string; id: number; kind: 'open' | 'close' | 'atom' }[];
}

const headingSelector = 'h1, h2, h3, h4, h5, h6, [role="heading"]';
const restrictedContainer = 'html, head, ul, ol, menu, dl, summary, select, option, textarea, iframe, object, svg, math';
const flowDisplays = new Set(['block', 'flow-root', 'list-item']);
const unsafeInsertionAncestors = ':not(table)[role="table"], [role="grid"], a, button, summary, select, option, textarea, [role="button"], [role="link"], [role="menuitem"], [role="tab"], [contenteditable]:not([contenteditable="false"])';
const unsafeBodyAncestors = `table, ${unsafeInsertionAncestors}`;
const textWrapperDisplays = new Set(['inline', 'inline flow', 'contents']);
const textWrapperBlockers = 'button, input, textarea, select, label, summary, details, slot, [is], [tabindex], [onclick], [contenteditable], [role]:not([role="text"])';
const dimmedOriginalAttribute = 'data-wuji-dimmed-original';
const styledDocuments = new WeakSet<Document>();

function dimOriginalParagraph(original: Element) {
  const document = original.ownerDocument;
  if (!styledDocuments.has(document)) {
    const styles = new CSSStyleSheet();
    styles.replaceSync(`[${dimmedOriginalAttribute}] { opacity: 0.5 !important; }`);
    document.adoptedStyleSheets.push(styles);
    styledDocuments.add(document);
  }
  original.setAttribute(dimmedOriginalAttribute, '');
}

export function readLayout(text: string): InlineLayout {
  const slots = [''];
  const markers: InlineLayout['markers'] = [];
  let cursor = 0;
  for (const match of text.matchAll(/\\(?:\\|\[\/?\d+\/?\])|\[(\/?)(\d+)(\/?)\]/gu)) {
    const [token, close, id, atom] = match;
    slots[markers.length] += text.slice(cursor, match.index);
    cursor = match.index + token.length;
    if (!id) {
      slots[markers.length] += token.slice(1);
    } else {
      markers.push({ token, id: Number(id), kind: close ? 'close' : atom ? 'atom' : 'open' });
      slots.push('');
    }
  }
  slots[markers.length] += text.slice(cursor);
  return { slots, markers };
}

function stillMatches(segment: TranslationSegment): boolean {
  const { root, rootParent, anchor, anchorParent, inline, sources } = segment;
  return root.isConnected && root.parentElement === rootParent
    && anchor.isConnected && anchor.parentElement === anchorParent && root.contains(anchor)
    && (segment.siteParagraphText === undefined || root.textContent === segment.siteParagraphText)
    && sources.every(({ node, parent, value, whole, start }) => node.isConnected && node.parentElement === parent
      && root.contains(node) && (node instanceof Text
        ? (whole ? node.data : node.data.slice(start, start + value.length)) === value
        : node.textContent === value))
    && [...inline.values()].every(({ element, parent, href }) => element.isConnected
      && root.contains(element) && element.parentElement === parent && element.getAttribute('href') === href);
}

function checkCoverage(
  target: Element, sources: readonly SegmentSource[], body: boolean, line?: LineRange,
  isExcluded?: (element: Element) => boolean,
): PageSegmentBlock | undefined {
  const isVisible = createVisibilityCheck(target.ownerDocument);
  if (!isVisible(target) || isExcluded?.(target)) return { reason: 'stale' };
  if (sources.some(source => !source.whole || !target.contains(source.node))) return { reason: 'partialSource', evidence: { element: target } };
  const owned = new Set(sources.map(source => source.node));
  const actual: (Text | Element)[] = [];
  let visited = 0;

  function walk(element: Element, depth: number, insideWrapper = false): PageSegmentBlock | undefined {
    if (depth > 24) return { reason: 'complexContent', evidence: { element, condition: 'depth', actual: depth, limit: 24 } };
    const localLine = element === target ? line : undefined;
    for (let child = localLine?.first ?? element.firstChild; child && child !== localLine?.before; child = child.nextSibling) {
      if (++visited > 240) return { reason: 'complexContent', evidence: { element, condition: 'nodes', actual: visited, limit: 240 } };
      if (child instanceof Text) {
        if (owned.has(child) || child.data.trim()) actual.push(child);
      } else if (child instanceof Element) {
        const role = classifyElement(child);
        if (role === 'prune' || isExcluded?.(child)) continue;
        if (insideWrapper && !isTextWrapperElement(child)) {
          return { reason: 'complexContent', detail: `<${child.localName}>`, evidence: describeWrapperEvidence(child) };
        }
        if (owned.has(child)) {
          actual.push(child);
          continue;
        }
        if (role === 'atom') return { reason: 'sourceCoverage', evidence: { element: target } };
        const needsWrapperCheck = body && role !== 'inline';
        if (child.localName === 'br' || (needsWrapperCheck && !isTextWrapperElement(child))) {
          return { reason: 'complexContent', detail: `<${child.localName}>`, evidence: describeWrapperEvidence(child) };
        }
        const issue = walk(child, depth + 1, insideWrapper || needsWrapperCheck);
        if (issue) return issue;
      }
    }
  }

  const issue = walk(target, 0);
  if (issue) return issue;
  if (actual.length !== sources.length || sources.some(({ node }, index) => node !== actual[index])) {
    return { reason: 'sourceCoverage', evidence: { element: target } };
  }
}

// 仅补充失败依据
function describeWrapperEvidence(element: Element): NonNullable<PageSegmentBlock['evidence']> {
  const constraints = textWrapperBlockers.split(', ').filter(selector => element.matches(selector));
  if (!(element instanceof HTMLElement)) constraints.push('namespace');
  if (element.shadowRoot) constraints.push('shadowRoot');
  if (element.assignedSlot) constraints.push('assignedSlot');
  const style = element.ownerDocument.defaultView?.getComputedStyle(element);
  if (style) {
    if (!textWrapperDisplays.has(style.display)) constraints.push(`display: ${style.display}`);
    if (style.cssFloat === 'left' || style.cssFloat === 'right') constraints.push(`float: ${style.cssFloat}`);
    if (style.position !== 'static' && style.position !== 'relative') constraints.push(`position: ${style.position}`);
  }
  return { element, condition: element.localName === 'br' ? 'break' : 'wrapper', constraints };
}

function isTextWrapperElement(element: Element): boolean {
  if (!(element instanceof HTMLElement) || element.shadowRoot || element.assignedSlot || element.matches(textWrapperBlockers)) return false;
  const style = element.ownerDocument.defaultView?.getComputedStyle(element);
  return !!style && textWrapperDisplays.has(style.display) && style.float !== 'left' && style.float !== 'right'
    && (style.position === 'static' || style.position === 'relative');
}

export function createInline(document: Document, source: SegmentInline, atom: boolean): HTMLElement {
  const original = source.element;
  const tag = original.matches(cloneableInlineSelector) ? original.localName : 'span';
  let href: URL | undefined;
  if (tag === 'a' && source.href) {
    try {
      const url = new URL(source.href, original.baseURI);
      if (['http:', 'https:', 'mailto:', 'tel:'].includes(url.protocol)) href = url;
    } catch {
      // 无效链接按文字显示
    }
  }
  const element = document.createElement(tag === 'a' && !href ? 'span' : tag);
  if (element instanceof HTMLAnchorElement && href) {
    element.href = href.href;
    if (original.getAttribute('target') === '_blank') {
      element.target = '_blank';
      element.rel = 'noopener noreferrer';
    }
  }
  const style = document.defaultView?.getComputedStyle(original);
  if (style) {
    element.style.color = style.color;
    element.style.fontWeight = style.fontWeight;
    element.style.fontStyle = style.fontStyle;
    element.style.textDecorationLine = style.textDecorationLine;
  }
  if (atom) element.textContent = original.textContent;
  return element;
}

function directChildOf(node: Node, parent: Element): ChildNode | undefined {
  let child = node;
  while (child.parentNode && child.parentNode !== parent) child = child.parentNode;
  if (child.parentNode === parent) return child as ChildNode;
}

function isContentBoundary(node: Node): boolean {
  return node instanceof Element && classifyElement(node) === 'boundary';
}

function lineIn(container: Element, sources: readonly SegmentSource[]): LineRange | undefined {
  const firstSource = sources[0];
  const lastSource = sources.at(-1);
  if (!firstSource || !lastSource) return;
  let first = directChildOf(firstSource.node, container);
  const last = directChildOf(lastSource.node, container);
  if (!first || !last) return;
  let visited = 0;
  while (first.previousSibling && !isContentBoundary(first.previousSibling)) {
    if (++visited > 240) return;
    first = first.previousSibling;
  }
  let before = last.nextSibling;
  while (before && !isContentBoundary(before)) {
    if (++visited > 240) return;
    before = before.nextSibling;
  }
  if (first.previousSibling || before) return { first, before };
}

function isShortSegment(text: string): boolean {
  return !/[\r\n]/u.test(text) && Array.from(text).length <= 24 && text.split(/\s+/u).length <= 4;
}

function isLineClamped(style: CSSStyleDeclaration): boolean {
  return Number.parseInt(style.getPropertyValue('-webkit-line-clamp'), 10) > 0;
}

function hasClippingAncestor(container: Element, view: Window): boolean {
  const { body, documentElement } = container.ownerDocument;
  for (let node: Element | null = container; node && node !== body && node !== documentElement; node = node.parentElement) {
    const style = view.getComputedStyle(node);
    if (textWrapperDisplays.has(style.display)) continue;
    if (isLineClamped(style)) return true;
    if (style.overflowY !== 'hidden' && style.overflowY !== 'clip') continue;
    const height = node.computedStyleMap?.().get('height')?.toString();
    if ((height && height !== 'auto') || (style.maxHeight && style.maxHeight !== 'none')
      || node.scrollHeight > node.clientHeight + 1) return true;
  }
  return false;
}

function findTableCell(root: Element, table: Element): Element | null {
  const cell = root.closest('td, th');
  return cell?.closest('table') === table ? cell : null;
}

function bilingualPlacement(segment: TranslationSegment): PageSegmentBlock | Placement {
  const { root, sources } = segment;
  const unsafeAncestor = root.closest(unsafeInsertionAncestors);
  if (unsafeAncestor) return { reason: 'unsafeAncestor', detail: `<${unsafeAncestor.localName}>`, evidence: { element: unsafeAncestor, condition: 'ancestor' } };
  const table = root.closest('table');
  const cell = table && findTableCell(root, table);
  if (table && !cell) return { reason: 'unsafeAncestor', detail: '<table>', evidence: { element: table, condition: 'ancestor' } };
  const view = root.ownerDocument.defaultView;
  if (!view) return { reason: 'rootLayout', evidence: { element: root } };

  const heading = root.closest(headingSelector);
  const short = isShortSegment(segment.original);
  let lastBlock: PageSegmentBlock = { reason: 'unsupportedRoot', detail: `<${root.localName}>`, evidence: { element: root } };
  for (let owner: Element | null = root, depth = 0; owner && depth < 4; owner = owner.parentElement, depth++) {
    if (owner.matches(restrictedContainer) || owner === owner.ownerDocument.body) break;
    const parent = owner.parentElement;
    if (!parent || owner.namespaceURI !== 'http://www.w3.org/1999/xhtml') break;
    const style = view.getComputedStyle(owner);
    if (['absolute', 'fixed'].includes(style.position)) return { reason: 'rootLayout', detail: `<${owner.localName}> ${style.position}`, evidence: { element: owner, condition: 'position' } };

    const isCell = owner === cell;
    const isFlow = flowDisplays.has(style.display);
    const line = owner === root && (isFlow || isCell) ? lineIn(owner, sources) : undefined;
    const issue = checkCoverage(owner, sources, true, line, segment.isExcluded);
    if (issue) return issue;

    const wrapping = !/(?:\bnowrap\b|^pre$)/u.test(style.whiteSpace);
    let placement: Placement | undefined;
    if (line) {
      placement = { container: owner, before: line.before, style, mode: short && wrapping ? 'inline' : 'break' };
    } else if (isCell) {
      placement = { container: owner, before: null, style, mode: short && wrapping ? 'inline' : 'break' };
    } else if (heading && owner === root && owner !== heading && (isFlow || style.display === 'inline-block' || style.display === 'inline')
      && !owner.localName.includes('-')) {
      // 保留标题文字项
      placement = { container: owner, before: null, style, mode: wrapping ? 'inline' : 'break' };
    } else if (short && wrapping && (isFlow || style.display === 'inline-block')) {
      // 行内译文留在原内容项内
      placement = { container: owner, before: null, style, mode: 'inline' };
    } else if (short && wrapping && style.display === 'inline' && !parent.matches(restrictedContainer)
      && flowDisplays.has(view.getComputedStyle(parent).display)) {
      placement = { container: parent, before: owner.nextSibling, style, mode: 'inline' };
    }

    if (placement && !hasClippingAncestor(placement.container, view)) return placement;
    if (isCell) return { reason: 'rootLayout', detail: `<${owner.localName}>`, evidence: { element: owner } };
    const parentStyle = view.getComputedStyle(parent);
    const column = parentStyle.display === 'flex' && parentStyle.flexDirection === 'column'
      && parentStyle.flexWrap === 'nowrap' && /^(?:normal|start|flex-start)$/u.test(parentStyle.justifyContent)
      && style.order === '0';
    const inside = owner.matches('li, dd, figcaption, dt') || parent.matches(restrictedContainer);
    const blockItem = isFlow || style.display === 'flex' || style.display === 'grid'
      || (style.display === '-webkit-box' && isLineClamped(style));
    if (!inside && blockItem && (flowDisplays.has(parentStyle.display) || column) && !hasClippingAncestor(parent, view)) {
      const originalParagraph = heading || owner.querySelector(headingSelector) ? undefined : owner;
      return { container: parent, before: owner.nextSibling, style, mode: 'block', originalParagraph };
    }
    if ((isFlow || style.display === 'inline-block') && !hasClippingAncestor(owner, view)) {
      return { container: owner, before: null, style, mode: 'block' };
    }

    lastBlock = { reason: 'parentLayout', detail: `<${parent.localName}> ${parentStyle.display}`, evidence: { element: parent, condition: 'parent' } };
    if (owner === heading) break;
  }
  return lastBlock;
}

function usesInPlaceText(segment: TranslationSegment, mode: DisplayMode): boolean {
  return segment.siteParagraphText === undefined && (segment.display === 'translationOnly' || mode === 'translation-only');
}

function siteParagraphPlacement(segment: TranslationSegment): PageSegmentBlock | Placement {
  const { root } = segment;
  const parent = root.parentElement;
  const view = root.ownerDocument.defaultView;
  if (!(root instanceof HTMLElement) || !parent || !view || parent.matches(restrictedContainer)) {
    return { reason: 'unsafeAncestor', evidence: { element: root } };
  }
  const table = root.closest('table');
  const cell = table && findTableCell(root, table);
  // 链接译文插在链接外
  const insertionRoot = cell && root.matches('a[href]') ? parent : root;
  if (insertionRoot.closest(unsafeInsertionAncestors) || (table && !cell?.contains(parent))) {
    return { reason: 'unsafeAncestor', evidence: { element: insertionRoot.closest(unsafeInsertionAncestors) ?? table ?? insertionRoot, condition: 'ancestor' } };
  }
  const style = view.getComputedStyle(root);
  if (['absolute', 'fixed', 'sticky'].includes(style.position)) return { reason: 'rootLayout', evidence: { element: root, condition: 'position' } };
  const parentStyle = view.getComputedStyle(parent);
  if (cell && root.matches('a[href]') && (parent === cell || isTextWrapperElement(parent))) {
    if (hasClippingAncestor(parent, view)) return { reason: 'parentLayout', evidence: { element: parent, condition: 'parent' } };
    return { container: parent, before: root.nextSibling, style, mode: 'inline' };
  }
  const column = parentStyle.display === 'flex' && parentStyle.flexDirection === 'column';
  if (parent !== cell && !flowDisplays.has(parentStyle.display) && !column) return { reason: 'parentLayout', evidence: { element: parent, condition: 'parent' } };
  return { container: parent, before: root.nextSibling, style, mode: 'block' };
}

function timerPlacement(segment: TranslationSegment, mode: DisplayMode): PageSegmentBlock | Placement {
  const binding = segment.liveTimer!;
  const { owner, parent } = binding;
  if (readLiveValues(binding) === undefined) return { reason: 'stale' };
  if (!(owner instanceof HTMLElement) || parent.matches(restrictedContainer)
    || owner.closest(unsafeBodyAncestors)) return { reason: 'unsafeAncestor', evidence: { element: owner } };

  const style = owner.ownerDocument.defaultView!.getComputedStyle(owner);
  if (!flowDisplays.has(style.display) || style.display === 'list-item'
    || ['absolute', 'fixed', 'sticky'].includes(style.position)) return { reason: 'rootLayout', evidence: { element: owner } };
  if (mode === 'translation-only' && (!owner.matches('div, p')
    || owner.matches('[tabindex], [role]:not([role="timer"]), [aria-live]')
    || owner.querySelector('a, button, input, select, textarea, [tabindex], [role]:not([role="timer"]), [contenteditable], [aria-live], audio, video, iframe, img, svg'))) {
    return { reason: 'unsafeAncestor', evidence: { element: owner } };
  }
  return { container: parent, before: owner.nextSibling, style, mode: 'block' };
}

export function getPageSegmentBlock(segment: TranslationSegment, mode: DisplayMode = 'bilingual'): PageSegmentBlock | undefined {
  if (segment.fragment) {
    const complete = segment.fragment.group.complete;
    if (!complete || !stillMatches(segment)) return { reason: 'stale' };
    return getPageSegmentBlock(complete, mode);
  }
  if (segment.liveTimer) {
    const placement = timerPlacement(segment, mode);
    return 'reason' in placement ? placement : undefined;
  }
  if (!stillMatches(segment)) return { reason: 'stale' };
  if (usesInPlaceText(segment, mode)) return checkCoverage(segment.anchor, segment.sources, false,
    lineIn(segment.anchor, segment.sources), segment.isExcluded);
  const placement = segment.siteParagraphText !== undefined ? siteParagraphPlacement(segment) : bilingualPlacement(segment);
  if ('reason' in placement) return placement;
}

export function canApplyPageSegment(segment: TranslationSegment, mode: DisplayMode): boolean {
  return !getPageSegmentBlock(segment, mode);
}

function applySkipReason(block: PageSegmentBlock): ApplySkipReason {
  return block.reason === 'stale' || block.reason === 'sourceCoverage' ? 'stale' : 'layout';
}

function insertBilingual(segment: TranslationSegment, layout: InlineLayout, displayMode: DisplayMode): Edit | ApplySkipReason {
  const binding = segment.liveTimer;
  const placement = binding ? timerPlacement(segment, displayMode)
    : segment.siteParagraphText !== undefined ? siteParagraphPlacement(segment) : bilingualPlacement(segment);
  if ('reason' in placement) return applySkipReason(placement);
  const { container, before, style: rootStyle, mode, originalParagraph } = placement;
  const typography = displayMode === 'bilingual' ? readSourceTypography(segment.sources) ?? rootStyle : rootStyle;
  const { id, inline } = segment;
  const document = container.ownerDocument;
  const element = document.createElement('span');
  element.setAttribute('data-wuji-page-translation', '');
  element.setAttribute('data-wuji-segment-id', id);
  element.setAttribute('dir', 'auto');
  element.style.cssText = 'white-space:pre-wrap;overflow-wrap:anywhere';
  if (mode === 'block') {
    element.style.display = 'block';
    element.style.marginBlock = '0.25em 0.5em';
  } else {
    element.style.display = 'inline';
    if (mode === 'inline') element.append(document.createTextNode('    '));
    else element.append(document.createElement('br'));
  }
  element.style.fontFamily = rootStyle.fontFamily;
  element.style.fontSize = typography.fontSize;
  element.style.fontWeight = rootStyle.fontWeight;
  element.style.fontStyle = rootStyle.fontStyle;
  element.style.lineHeight = typography.lineHeight;
  element.style.color = rootStyle.color;
  element.style.textAlign = rootStyle.textAlign;
  const stack: { id: number; element: HTMLElement }[] = [{ id: 0, element }];
  const liveValues = binding && readLiveValues(binding);
  const valueNodes = binding && new Map<number, HTMLElement>();
  for (let index = 0; index < layout.slots.length; index++) {
    const current = stack.at(-1)!;
    current.element.append(document.createTextNode(layout.slots[index]!));
    const marker = layout.markers[index];
    if (!marker) break;
    if (binding?.slots.has(marker.id)) {
      if (!valueNodes || valueNodes.has(marker.id) || marker.kind !== 'atom') return 'inlineOrder';
      const value = liveValues?.get(marker.id);
      if (value === undefined) return 'stale';
      const node = document.createElement('span');
      node.style.fontVariantNumeric = 'tabular-nums';
      node.setAttribute('aria-live', 'off');
      node.textContent = value;
      current.element.append(node);
      valueNodes.set(marker.id, node);
      continue;
    }
    const source = inline.get(marker.id);
    if (!source) return 'inlineOrder';
    if (marker.kind === 'close') {
      if (current.id !== marker.id) return 'inlineOrder';
      stack.pop();
    } else {
      const child = marker.kind === 'atom' && source.element.localName === 'br'
        ? document.createElement('br') : createInline(document, source, marker.kind === 'atom');
      current.element.append(child);
      if (marker.kind === 'open') stack.push({ id: marker.id, element: child });
    }
  }
  if (stack.length !== 1 || (binding && valueNodes?.size !== binding.slots.size)) return 'inlineOrder';
  container.insertBefore(element, before);
  if (originalParagraph) dimOriginalParagraph(originalParagraph);
  let hidden: HiddenTimer | undefined;
  if ((binding || segment.siteParagraphText !== undefined) && displayMode === 'translation-only') {
    const owner = (binding?.owner ?? segment.root) as HTMLElement;
    hidden = { owner, display: owner.style.getPropertyValue('display'), priority: owner.style.getPropertyPriority('display') };
    owner.style.setProperty('display', 'none', 'important');
  }
  return { element, segment, valueNodes, hidden, dimmedOriginal: originalParagraph };
}

function replaceTextInPlace(
  segment: TranslationSegment, layout: InlineLayout, write: (node: Text, value: string) => void,
): Edit | ApplySkipReason {
  const issue = checkCoverage(segment.anchor, segment.sources, false,
    lineIn(segment.anchor, segment.sources), segment.isExcluded);
  if (issue) return applySkipReason(issue);
  const original = readLayout(segment.text);
  if (layout.markers.length !== original.markers.length
    || layout.markers.some(({ token }, index) => token !== original.markers[index]?.token)) return 'inlineOrder';

  const sources = new Map<number, (SegmentSource & { node: Text })[]>();
  for (const source of segment.sources) {
    if (!(source.node instanceof Text)) continue;
    const group = sources.get(source.slot) ?? [];
    group.push({ ...source, node: source.node });
    sources.set(source.slot, group);
  }
  const texts: TextChange[] = [];
  for (const [slot, after] of layout.slots.entries()) {
    const before = original.slots[slot]!;
    if (before === after) continue;
    const group = sources.get(slot) ?? [];
    if (!before.trim() && after.trim()) return 'inlineOrder';
    if (!group.length) {
      if (before.trim() || after.trim()) return 'inlineOrder';
      continue;
    }
    const first = group[0]!;
    const last = group.at(-1)!;
    if (group.some(source => source.parent !== first.parent)) return 'inlineOrder';
    const leading = slot === 0 ? first.value.match(/^\s*/u)?.[0] ?? '' : '';
    const trailing = slot === layout.slots.length - 1 ? last.value.match(/\s*$/u)?.[0] ?? '' : '';
    let replacement = slot === 0 ? after.trimStart() : after;
    if (slot === layout.slots.length - 1) replacement = replacement.trimEnd();
    replacement = leading + replacement + trailing;
    // 同槽片段合并回填
    for (const source of group) {
      const next = source === first ? replacement : '';
      if (next !== source.value) texts.push({ node: source.node, parent: source.parent, before: source.value, after: next });
    }
  }
  for (const change of texts) write(change.node, change.after);
  return texts.length ? { texts, segment } : 'unchanged';
}

export function createPageTranslationRenderer(onTextWrite?: (node: Text, before: string, after: string) => void) {
  const edits = new Map<string, Edit>();
  const editsByAnchor = new WeakMap<Element, Set<string>>();
  const translatedTexts = new WeakMap<Text, TextChange>();

  function write(node: Text, value: string) {
    onTextWrite?.(node, node.data, value);
    node.data = value;
  }

  function syncBilingualVisibility(edit: Extract<Edit, { element: HTMLElement }>) {
    const { segment, element } = edit;
    const view = segment.anchor.ownerDocument.defaultView;
    if (!view) return;
    let visible = true;
    for (let node: Element | null = edit.hidden ? edit.hidden.owner.parentElement : segment.anchor; node; node = node.parentElement) {
      const style = view.getComputedStyle(node);
      if (node.hasAttribute('hidden') || style.display === 'none' || style.contentVisibility === 'hidden'
        || (node === segment.anchor && ['hidden', 'collapse'].includes(style.visibility))) {
        visible = false;
        break;
      }
    }
    if (!visible && edit.visibleDisplay === undefined) {
      edit.visibleDisplay = element.style.display;
      element.style.setProperty('display', 'none', 'important');
    } else if (visible && edit.visibleDisplay !== undefined) {
      element.style.display = edit.visibleDisplay;
      edit.visibleDisplay = undefined;
    }
  }

  function reconcileBilingualEdits(targets: ReadonlySet<Node>): string[] {
    if (!targets.size) return [];
    const changed = [...targets];
    const removed: string[] = [];
    for (const [id, edit] of edits) {
      if (!('element' in edit) || edit.segment.liveTimer) continue;
      const { anchor } = edit.segment;
      if (anchor.isConnected && !changed.some(target => target.contains(anchor) || anchor.contains(target))) continue;
      if (!edit.element.isConnected || !stillMatches(edit.segment)) {
        restore([id]);
        removed.push(id);
      } else syncBilingualVisibility(edit);
    }
    return removed;
  }

  function currentSources(edit: Edit): TranslationSourceRange[] | undefined {
    const { segment } = edit;
    if ('element' in edit && !edit.element.isConnected) return;
    const changes = new Map('texts' in edit ? edit.texts.map(change => [change.node, change] as const) : []);
    if ([...changes.values()].some(change => !change.node.isConnected
      || change.node.parentElement !== change.parent || change.node.data !== change.after)) return;
    const sources = segment.sources.map(source => ({ ...source,
      value: changes.get(source.node as Text)?.after ?? (segment.liveTimer
        ? source.node instanceof Text ? source.node.data.slice(source.start) : source.node.textContent
        : source.value),
    }));
    if (segment.liveTimer ? !readLiveValues(segment.liveTimer) : !stillMatches({ ...segment, sources })) return;
    return sources;
  }

  function hasRenderedOverlap(sources: readonly TranslationSourceRange[]): boolean {
    if (!Array.isArray(sources)) return false;
    const ids = new Set<string>();
    function remember(element: Element) {
      for (const id of editsByAnchor.get(element) ?? []) ids.add(id);
    }
    for (const source of sources) {
      if (!source || !(source.node instanceof Text || source.node instanceof Element)) return false;
      for (let element = source.node instanceof Element ? source.node : source.node.parentElement;
        element; element = element.parentElement) remember(element);
      if (source.node instanceof Element) source.node.querySelectorAll('*').forEach(remember);
    }
    for (const id of ids) {
      const edit = edits.get(id);
      const occupied = edit && currentSources(edit);
      if (occupied && translationSourcesOverlap(sources, occupied)) return true;
    }
    return false;
  }

  function hasBilingualEdit(segment: TranslationSegment): boolean {
    for (const id of editsByAnchor.get(segment.anchor) ?? []) {
      const edit = edits.get(id);
      if (!edit || !('element' in edit) || !edit.element.isConnected || edit.segment.liveTimer) continue;
      const sources = edit.segment.sources;
      if (sources.length === segment.sources.length && sources.every(({ node, start, value }, index) => {
        const other = segment.sources[index];
        return node === other?.node && start === other.start && value === other.value;
      })) return true;
    }
    return false;
  }

  function apply(segments: readonly TranslationSegment[], translations: readonly PageBatchTranslation[], mode: DisplayMode = 'bilingual') {
    const skipped: { id: string; reason: ApplySkipReason }[] = [];
    let applied = 0;

    const source = new Map(segments.map(segment => [segment.id, segment]));
    for (const { id, translation } of translations) {
      if (edits.has(id)) continue;
      const segment = source.get(id);
      let result: Edit | ApplySkipReason;
      if (!segment || (!segment.liveTimer && !stillMatches(segment))) result = 'stale';
      else if (translation === segment.text || (!segment.liveTimer && !usesInPlaceText(segment, mode)
        && hasBilingualEdit(segment))
        || hasOtherTranslation(segment.anchor.ownerDocument, 'page', segment.sources)) result = 'unchanged';
      else {
        const layout = readLayout(translation);
        result = !segment.liveTimer && usesInPlaceText(segment, mode)
          ? replaceTextInPlace(segment, layout, write) : insertBilingual(segment, layout, mode);
      }
      if (typeof result === 'string') skipped.push({ id, reason: result });
      else {
        edits.set(id, result);
        const anchor = result.segment.anchor;
        let ids = editsByAnchor.get(anchor);
        if (!ids) {
          ids = new Set();
          editsByAnchor.set(anchor, ids);
        }
        ids.add(id);
        if ('element' in result && !segment?.liveTimer) syncBilingualVisibility(result);
        if ('texts' in result) {
          for (const change of result.texts) translatedTexts.set(change.node, change);
        }
        applied++;
        result.segment.anchor.ownerDocument.dispatchEvent(new Event(pageTranslationRenderedEvent));
      }
    }
    return { applied, skipped };
  }

  function restore(ids: Iterable<string> = edits.keys()) {
    let preserved = 0;
    for (const id of ids) {
      const edit = edits.get(id);
      if (!edit) continue;
      edits.delete(id);
      const anchor = edit.segment.anchor;
      const anchorEdits = editsByAnchor.get(anchor);
      anchorEdits?.delete(id);
      if (!anchorEdits?.size) editsByAnchor.delete(anchor);
      if ('element' in edit) {
        edit.element.remove();
        edit.dimmedOriginal?.removeAttribute(dimmedOriginalAttribute);
        const hidden = edit.hidden;
        if (hidden && ownsTimerHide(hidden)) {
          hidden.owner.style.setProperty('display', hidden.display, hidden.priority);
        }
        continue;
      }
      for (const { node, parent, before, after } of edit.texts) {
        translatedTexts.delete(node);
        if (node.isConnected && node.parentElement === parent && node.data === after) write(node, before);
        else preserved++;
      }
      // 文字替换会移动 Range 边界
      const { segment } = edit;
      const first = segment.sources[0]?.node;
      const last = segment.sources.at(-1)?.node;
      if (first && last && stillMatches(segment)) {
        if (first instanceof Text) segment.range.setStart(first, 0);
        else segment.range.setStartBefore(first);
        if (last instanceof Text) segment.range.setEnd(last, last.length);
        else segment.range.setEndAfter(last);
      }
    }
    return preserved;
  }

  function ownsTimerHide({ owner }: HiddenTimer): boolean {
    return owner.style.getPropertyValue('display') === 'none' && owner.style.getPropertyPriority('display') === 'important';
  }

  function refreshLiveTimer(owner: Element): string[] {
    const removed: string[] = [];
    for (const id of editsByAnchor.get(owner) ?? []) {
      const edit = edits.get(id);
      if (!edit) continue;
      const binding = edit.segment.liveTimer;
      const values = binding && readLiveValues(binding);
      if ('element' in edit && edit.valueNodes && values
        && edit.element.parentElement === binding?.parent && (!edit.hidden || ownsTimerHide(edit.hidden))) {
        for (const [marker, node] of edit.valueNodes) {
          const value = values.get(marker)!;
          if (node.textContent !== value) node.textContent = value;
        }
      } else {
        restore([id]);
        removed.push(id);
      }
    }
    return removed;
  }

  function prepareMenuScan(root: Element) {
    for (const [id, edit] of edits) {
      if (!('texts' in edit) || !root.contains(edit.segment.anchor)) continue;
      const { anchor, sources } = edit.segment;
      const changed = sources.some(({ node, parent, value }) => !anchor.contains(node)
        || node.parentElement !== parent || (node instanceof Text
          ? node.data !== (translatedTexts.get(node)?.after ?? value) : node.textContent !== value));
      if (changed || checkCoverage(anchor, sources, false, lineIn(anchor, sources), edit.segment.isExcluded)) restore([id]);
    }
  }

  return {
    apply, restore, prepareMenuScan, refreshLiveTimer, reconcileBilingualEdits, hasRenderedOverlap,
    isTranslatedText: (node: Text) => translatedTexts.get(node)?.after === node.data,
    readOriginalText(node: Text) {
      const change = translatedTexts.get(node);
      return change?.after === node.data ? change.before : node.data;
    },
  };
}
