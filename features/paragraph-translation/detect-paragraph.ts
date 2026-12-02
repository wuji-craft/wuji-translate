import { findSiteParagraph, isExcludedForParagraph, navigationSelector, semanticControlSelector } from '@/features/page-translation/classify';
import { afterInlineAttachments, isInlineOrnament } from '@/features/page-translation/content-policy';
import { detectTextLanguage } from '@/services/language-detection';
import type { TranslationLanguageCode } from '@/shared/languages';

interface ParagraphPoint {
  // 使用视口坐标
  x: number;
  y: number;
}

interface ParagraphCandidate {
  text: string;
  preserveMentions: boolean;
  range: Range;
  protectedParts: { node: Text; text: string }[];
  sourceParts: ({ node: Text; text: string; preserve: boolean } | { node: Element; text: '\n' })[];
  owner: Element;
  // 挂载在锚点之后
  insertion: { container: Element; after: ChildNode };
}

export interface DetectedParagraph extends ParagraphCandidate {
  sourceLanguage: string;
}

type TextPart = { kind: 'text'; node: Text; preserve: boolean };
type Part = TextPart | { kind: 'break' | 'boundary'; node: Element };
type ReadStyle = (element: Element) => CSSStyleDeclaration;

const article = 'main, article, [role="main"], [role="article"]';
const pageRegion = 'header, footer, aside, [role="complementary"]';
const controls = `${semanticControlSelector}, input, select, textarea`;
const invisible = [
  '[hidden]', '[aria-hidden="true"]', '.sr-only', '.visually-hidden',
  '[data-wuji-page-translation]', '[data-wuji-paragraph-translation]', '[data-wuji-page-preview]', 'wuji-selection',
].join(', ');
const excluded = [
  controls, 'script, style, noscript, template, pre, svg, canvas, video, iframe, math, .katex, .MathJax, mjx-container',
  navigationSelector, 'search, [role="tablist"], [role="toolbar"]',
  '[role="banner"], [role="contentinfo"], [role="search"], [role="math"]',
  'h1, h2, h3, h4, h5, h6, [role="heading"], [contenteditable]:not([contenteditable="false"])',
].join(', ');
const unsafeAncestor = 'table, [role="table"], [role="grid"], label, legend, summary';
const untranslated = '[translate="no"], .notranslate';
const protectedInline = 'code, kbd, samp';
const inlineMarkup = `a, span, strong, b, em, i, u, s, sup, sub, small, mark, q, cite, abbr, time, ${protectedInline}`;
const linkWrapper = 'div, span, strong, b, em, i, u, s, small, mark';
const definiteProse = 'p, li, blockquote, [role="paragraph"], [role="listitem"]';
const flow = new Set(['block', 'block flow', 'flow-root', 'block flow-root', 'list-item']);
const inlineDisplay = new Set(['inline', 'inline flow', 'contents', 'ruby', 'ruby-base', 'ruby-text']);
const inlineBox = new Set(['inline-block', 'inline flow-root', 'inline-flex', 'inline flex', 'inline-grid', 'inline grid']);
const endPunctuation = /[.!?。！？…]["'”’»）)\]】」』]*$/u;
const wordSegmenter = new Intl.Segmenter(undefined, { granularity: 'word' });
// 限制单块遍历成本
const maxNodes = 1_500;

function isHidden(element: Element, style: CSSStyleDeclaration): boolean {
  return element.matches(invisible) || style.display === 'none' || style.opacity === '0'
    || style.visibility === 'hidden' || style.visibility === 'collapse' || style.contentVisibility === 'hidden';
}

function isInlineLinkWrapper(element: Element): boolean {
  let current = element;
  while (current.matches(linkWrapper) && !current.matches('[role], [tabindex], [contenteditable]')) {
    if (current.childElementCount !== 1 || Array.from(current.childNodes).some(
      node => node.nodeType === Node.TEXT_NODE && !!node.textContent?.trim(),
    )) return false;
    current = current.firstElementChild!;
  }
  return current.matches('a[href]') && !current.querySelector(`a, ${controls}, [tabindex], [contenteditable]`);
}

function isInline(element: Element, display: string): boolean {
  return inlineDisplay.has(display)
    || (inlineBox.has(display) && (element.matches(inlineMarkup) || isInlineLinkWrapper(element)));
}

function hitText(document: Document, { x, y }: ParagraphPoint): Text | undefined {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return;
  const hit = document.elementFromPoint(x, y);
  if (!hit) return;
  const position = document.caretPositionFromPoint?.(x, y);
  const fallback = position ? undefined : document.caretRangeFromPoint?.(x, y);
  const node = position?.offsetNode ?? fallback?.startContainer;
  const offset = position?.offset ?? fallback?.startOffset;
  if (!(node instanceof Text) || !node.data.trim() || offset === undefined || !hit.contains(node)) return;

  // 用字符范围排除空白
  const probe = document.createRange();
  for (const index of [offset, offset - 1]) {
    if (index < 0 || index >= node.length || /\s/u.test(node.data[index]!)) continue;
    probe.setStart(node, index);
    probe.setEnd(node, index + 1);
    if (Array.from(probe.getClientRects()).some(rect => rect.width > 0 && rect.height > 0
      && x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom)) return node;
  }
}

function findOwner(text: Text, body: HTMLElement, styleOf: ReadStyle, siteOwner: Element | null): Element | undefined {
  const origin = text.parentElement;
  if (!origin || !body.contains(origin) || origin.closest(`${excluded}, ${unsafeAncestor}`)
    || (!siteOwner && origin.closest('[role="link"]'))) return;
  let owner = siteOwner ?? undefined;
  for (let element: Element | null = origin; element; element = element.parentElement) {
    const style = styleOf(element);
    if (isHidden(element, style) || (element.matches(pageRegion) && !element.closest(article))) return;
    if (!owner && element !== body && !isInline(element, style.display)) {
      if (!flow.has(style.display) || ['absolute', 'fixed'].includes(style.position)
        || element.matches('a, hr, ul, ol, dl, menu, form')) return;
      owner = element;
    }
  }
  return owner;
}

function readParts(owner: Element, styleOf: ReadStyle, siteParagraph: boolean): { parts: Part[]; controlCount: number } | undefined {
  const parts: Part[] = [];
  let controlCount = 0;
  let visited = 0;
  let node = owner.firstChild;
  while (node) {
    if (++visited > maxNodes) return;
    if (node instanceof Text && node.length) {
      parts.push({ kind: 'text', node, preserve: !!node.parentElement?.closest(untranslated) });
    } else if (node instanceof Element) {
      const style = styleOf(node);
      if (!isHidden(node, style) && !node.matches('img, svg, wbr') && !isInlineOrnament(node, style)) {
        if (node.localName === 'br') {
          parts.push({ kind: 'break', node });
        } else if (siteParagraph && (node.matches(`${excluded}, ${unsafeAncestor}`)
          || (node.localName.includes('-') && node.matches(untranslated)))) {
          // 跳过正文内控件
        } else if (!siteParagraph && (node.matches(excluded) || !isInline(node, style.display))) {
          // 遇块边界停止下探
          parts.push({ kind: 'boundary', node });
          if (node.matches(controls)) controlCount++;
        } else if (node.firstChild) {
          node = node.firstChild;
          continue;
        }
      }
    }
    while (node && !node.nextSibling && node.parentElement !== owner) node = node.parentElement;
    node = node?.nextSibling ?? null;
  }
  return { parts, controlCount };
}

function paragraphBounds(parts: readonly Part[], hit: number, splitOnSingleBreak: boolean): [number, number] {
  let start = 0;
  let firstBreak = -1;
  for (const [index, part] of parts.entries()) {
    if (part.kind === 'text') {
      // 空白不打断连续换行
      if (part.node.data.trim()) firstBreak = -1;
      continue;
    }
    if (part.kind === 'break' && !splitOnSingleBreak && firstBreak < 0) {
      firstBreak = index;
      continue;
    }
    const end = firstBreak < 0 ? index : firstBreak;
    if (hit < end) return [start, end];
    start = index + 1;
    firstBreak = -1;
  }
  return [start, parts.length];
}

function directChild(node: ChildNode, owner: Element): ChildNode {
  while (node.parentElement && node.parentElement !== owner) node = node.parentElement;
  return node;
}

function readProse(parts: readonly Part[], owner: Element, controlCount: number, styleOf: ReadStyle, siteParagraph: boolean): string | undefined {
  let prose = '';
  let linkLength = 0;
  let codeLength = 0;
  let hasProseOutsideLinks = false;
  for (const part of parts) {
    if (part.kind !== 'text' || part.preserve) {
      prose += ' ';
      continue;
    }
    const { data, parentElement } = part.node;
    if (parentElement?.closest(protectedInline)) {
      // 语种样本跳过代码
      codeLength += data.replace(/\s/gu, '').length;
      prose += ' ';
    } else {
      prose += data;
      if (parentElement?.closest('a[href]')) linkLength += data.replace(/\s/gu, '').length;
      else if (/\p{L}/u.test(data)) hasProseOutsideLinks = true;
    }
  }

  prose = prose.trim();
  if (!/\p{L}/u.test(prose)
    || /^(?:[a-z][\w+.-]*:\/\/\S+|www\.\S+|[^\s@]+@[^\s@]+\.[a-z]{2,})$/iu.test(prose)) return;
  const compact = prose.replace(/\s/gu, '');
  if (codeLength > compact.length || linkLength >= compact.length) return;
  // 忽略链接旁的计数
  if (linkLength > 0 && !hasProseOutsideLinks && owner.matches('li, [role="listitem"]')) return;

  const symbols = compact.match(/[\p{N}\p{P}\p{S}]/gu)?.length ?? 0;
  const mostlySymbols = symbols > Array.from(compact).length / 2;
  const clearProse = siteParagraph || owner.matches(definiteProse);
  // 保留明确的正文短句
  if (clearProse && !mostlySymbols && controlCount < 2) return prose;

  let words = 0;
  for (const word of wordSegmenter.segment(prose)) {
    if (word.isWordLike && /\p{L}/u.test(word.segment)) words++;
    if (words >= 15) break;
  }
  if ((mostlySymbols && words < 4) || (controlCount >= 2 && words < 8)) return;
  if (clearProse) return prose;

  const sentenceEnd = endPunctuation.test(prose);
  const style = styleOf(owner);
  const baseSize = parseFloat(styleOf(owner.parentElement ?? owner).fontSize);
  const headingLike = !sentenceEnd && words < 15 && parseFloat(style.fontWeight) >= 600
    && parseFloat(style.fontSize) > baseSize * 1.25;
  let score = words >= 8 ? 2 : words >= 4 ? 1 : -2;
  // 句末标点单独计分
  if (/[,.;:，。；：]/u.test(prose.replace(endPunctuation, ''))) score++;
  if (sentenceEnd) score++;
  if (owner.closest(article)) score++;
  if (linkLength / compact.length > 0.6) score -= 3;
  if (headingLike) score -= 3;
  if (mostlySymbols) score -= 3;
  return score >= 2 ? prose : undefined;
}

function findCandidate(document: Document, point: ParagraphPoint): (ParagraphCandidate & { prose: string }) | undefined {
  const view = document.defaultView;
  if (!view || !document.body) return;
  const hit = hitText(document, point);
  if (!hit?.parentElement) return;
  const styleOf: ReadStyle = element => view.getComputedStyle(element);
  const siteOwner = findSiteParagraph(hit.parentElement);
  const siteParagraph = !!siteOwner;
  const owner = findOwner(hit, document.body, styleOf, siteOwner);
  if (!owner || owner.closest(untranslated)) return;

  // 在禁译词外查区域
  let region = hit.parentElement;
  for (let marker = region.closest(untranslated); marker?.parentElement; marker = region.closest(untranslated)) {
    region = marker.parentElement;
  }
  if (isExcludedForParagraph(region, siteParagraph)) return;

  const result = readParts(owner, styleOf, siteParagraph);
  if (!result) return;
  const { parts, controlCount } = result;
  const index = parts.findIndex(part => part.node === hit);
  if (index < 0) return;
  const [start, end] = siteParagraph ? [0, parts.length] : paragraphBounds(parts, index, owner.localName !== 'p');
  const section = parts.slice(start, end);
  const textParts = section.filter((part): part is TextPart => part.kind === 'text' && !!part.node.data.trim());
  const first = textParts[0]?.node;
  const last = textParts.at(-1)?.node;
  const prose = readProse(section, owner, controlCount, styleOf, siteParagraph);
  if (!first || !last || !prose) return;

  const lastChild = directChild(last, owner);
  // 保证可在直属子节点之间插入
  const laterParts = parts.slice(end).filter(part => part.kind !== 'text' || !!part.node.data.trim());
  if (laterParts.some(part => directChild(part.node, owner) === lastChild)) return;
  const after = afterInlineAttachments(lastChild, element => !laterParts.some(part => directChild(part.node, owner) === element));
  const whole = !laterParts.length && !parts.slice(0, start).some(part => part.kind === 'boundary'
    || (part.kind === 'text' && !!part.node.data.trim()));
  const parent = owner.parentElement;
  // 避免新增同级布局项
  const insertAfterOwner = whole && parent && !owner.matches('li, dt, dd, figcaption, [role="listitem"]')
    && !parent.matches('p, ul, ol, dl, menu') && flow.has(styleOf(parent).display);

  const range = document.createRange();
  range.setStart(first, first.length - first.data.trimStart().length);
  range.setEnd(last, last.data.trimEnd().length);
  const text = section.map(part => part.kind === 'text' ? part.node.data.replace(/\s+/gu, ' ') : '\n')
    .join('').replace(/ *\n */gu, '\n').replace(/ {2,}/gu, ' ').trim();
  const protectedParts = textParts.filter(part => part.preserve).map(({ node }) => ({ node, text: node.data }));
  const sourceParts = section.flatMap<ParagraphCandidate['sourceParts'][number]>(part => {
    if (part.kind === 'text') return [{ node: part.node, text: part.node.data, preserve: part.preserve }];
    return part.kind === 'break' ? [{ node: part.node, text: '\n' as const }] : [];
  });
  const insertion = insertAfterOwner ? { container: parent, after: owner } : { container: owner, after };
  return { text, range, sourceParts, owner, protectedParts, insertion, prose, preserveMentions: siteParagraph };
}

function isDifferentLanguage(source: string, target: TranslationLanguageCode): boolean {
  const from = new Intl.Locale(source);
  const to = new Intl.Locale(target);
  if (from.language !== to.language) return true;
  // 只比较明确的变体
  if (from.script && to.script) return from.script !== to.script;
  return !!from.region && !!to.region && from.region !== to.region;
}

export async function detectParagraph(
  document: Document, point: ParagraphPoint, target: TranslationLanguageCode, signal?: AbortSignal,
): Promise<DetectedParagraph | undefined> {
  if (signal?.aborted) return;
  const candidate = findCandidate(document, point);
  if (!candidate) return;
  const detection = await detectTextLanguage(candidate.prose);
  const source = detection.candidates[0];
  // 混合语种保守跳过
  if (signal?.aborted || detection.status !== 'detected' || detection.reliable !== true
    || detection.candidates.length !== 1 || source?.percentage !== 100 || !isDifferentLanguage(source.language, target)) return;

  // 异步期间正文可能已被替换
  const current = findCandidate(document, point);
  if (!current || current.text !== candidate.text || current.prose !== candidate.prose
    || current.range.startContainer !== candidate.range.startContainer || current.range.startOffset !== candidate.range.startOffset
    || current.range.endContainer !== candidate.range.endContainer || current.range.endOffset !== candidate.range.endOffset) return;
  const { text, range, sourceParts, owner, protectedParts, insertion, preserveMentions } = current;
  return { text, range, sourceParts, owner, protectedParts, insertion, preserveMentions, sourceLanguage: source.language };
}
