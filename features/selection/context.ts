/**
 * 划词翻译上下文处理：
 * 识别选区类型，并以浏览器 Range 为锚点提取原句和前后文
 */
import type { TranslationLanguageCode } from '@/shared/languages';
import {
  selectionTranslationLimits,
  type SelectionMode,
  type SelectionTranslationRequest,
  type SelectionType,
} from '@/shared/selection-translation';

const sentenceEndingPattern = /(?:[。！？!?；;…]|\.)\s*$/u;
const punctuationOnlyPattern = /^[\p{P}\p{S}\s]+$/u;
const whitespaceCharacterPattern = /\s/u;
const textFlowBoundary = '\u2029';
const excludedContentSelector = 'script, style, noscript, template';
const boundaryDisplays = new Set([
  'block', 'flow-root', 'list-item',
  'table', 'table-row', 'table-cell', 'table-caption',
  'flex', 'inline-flex', 'grid', 'inline-grid',
]);

interface TextStep {
  node: Text;
  crossesBoundary: boolean;
}

interface StyleInfo {
  boundary: boolean;
  visible: boolean;
}

export function normalizeSelectionText(value: string): string {
  return value.replace(/\s+/gu, ' ').trim();
}

function countWords(text: string): number {
  const segmenter = new Intl.Segmenter(undefined, { granularity: 'word' });
  return Array.from(segmenter.segment(text)).filter(part => part.isWordLike).length;
}

export function classifySelection(text: string): { type: SelectionType; mode: SelectionMode } {
  const normalized = normalizeSelectionText(text);
  if (/\r|\n/u.test(text)) return { type: 'paragraph', mode: 'translate' };

  const wordCount = countWords(normalized);
  if (sentenceEndingPattern.test(normalized) || wordCount > 3) {
    return { type: 'sentence', mode: 'translate' };
  }
  if (wordCount <= 1) return { type: 'word', mode: 'lookup' };
  return { type: 'phrase', mode: 'lookup' };
}

export function validateSelectionText(text: string): 'valid' | 'empty' | 'too-long' {
  const normalized = normalizeSelectionText(text);
  if (!normalized || punctuationOnlyPattern.test(normalized)) return 'empty';
  return normalized.length > selectionTranslationLimits.selection ? 'too-long' : 'valid';
}

export function findLiveSelectionRange(text: string, savedRange?: Range): Range | undefined {
  const normalized = normalizeSelectionText(text);
  if (savedRange?.startContainer.isConnected && savedRange.endContainer.isConnected
    && normalizeSelectionText(savedRange.toString()) === normalized) return savedRange.cloneRange();
  const selection = window.getSelection();
  if (!selection?.rangeCount || normalizeSelectionText(selection.toString()) !== normalized) return undefined;
  return selection.getRangeAt(0).cloneRange();
}

function readStyleInfo(element: Element, cache: WeakMap<Element, StyleInfo>): StyleInfo {
  const cached = cache.get(element);
  if (cached) return cached;
  const style = window.getComputedStyle(element);
  const info = {
    boundary: element.matches('br, hr') || boundaryDisplays.has(style.display),
    visible: !element.matches(excludedContentSelector)
      && !element.hasAttribute('hidden')
      && element.getAttribute('aria-hidden') !== 'true'
      && style.display !== 'none'
      && style.visibility !== 'hidden'
      && style.visibility !== 'collapse',
  };
  cache.set(element, info);
  return info;
}

function isVisibleText(node: Text, root: Node, cache: WeakMap<Element, StyleInfo>): boolean {
  if (!node.data) return false;
  let element = node.parentElement;
  while (element && element !== root) {
    if (!readStyleInfo(element, cache).visible) return false;
    element = element.parentElement;
  }
  return !(root instanceof Element) || readStyleInfo(root, cache).visible;
}

function isBoundaryNode(node: Node, cache: WeakMap<Element, StyleInfo>): boolean {
  return node instanceof Element && readStyleInfo(node, cache).boundary;
}

function findTextInSubtree(
  node: Node,
  direction: 'forward' | 'backward',
  root: Node,
  cache: WeakMap<Element, StyleInfo>,
): Text | undefined {
  const pending = [node];
  while (pending.length) {
    const current = pending.pop()!;
    if (current instanceof Text) {
      if (isVisibleText(current, root, cache)) return current;
      continue;
    }
    if (current instanceof Element && !readStyleInfo(current, cache).visible) continue;
    const children = Array.from(current.childNodes);
    if (direction === 'forward') children.reverse();
    pending.push(...children);
  }
  return undefined;
}

function adjacentTextNode(
  from: Node,
  direction: 'forward' | 'backward',
  root: Node,
  cache: WeakMap<Element, StyleInfo>,
): TextStep | undefined {
  let current: Node | null = from;
  let crossesBoundary = false;

  while (current && current !== root) {
    const sibling: Node | null = direction === 'forward' ? current.nextSibling : current.previousSibling;
    if (sibling) {
      crossesBoundary ||= isBoundaryNode(current, cache) || isBoundaryNode(sibling, cache);
      const text = findTextInSubtree(sibling, direction, root, cache);
      if (text) return { node: text, crossesBoundary };
      current = sibling;
      continue;
    }

    const parent: Node | null = current.parentNode;
    if (!parent) break;
    crossesBoundary ||= isBoundaryNode(parent, cache);
    current = parent;
  }
  return undefined;
}

function textAtElementBoundary(
  container: Node,
  offset: number,
  direction: 'forward' | 'backward',
  root: Node,
  cache: WeakMap<Element, StyleInfo>,
): TextStep | undefined {
  const childOffset = direction === 'forward' ? offset : offset - 1;
  const child = childOffset >= 0 ? container.childNodes[childOffset] : undefined;
  if (child) {
    const text = findTextInSubtree(child, direction, root, cache);
    if (text) return { node: text, crossesBoundary: isBoundaryNode(child, cache) };
  }
  return adjacentTextNode(container, direction, root, cache);
}

function collectBeforeRange(
  range: Range,
  root: Node,
  maxLength: number,
  cache: WeakMap<Element, StyleInfo>,
): string {
  let text = '';
  let step: TextStep | undefined;
  if (range.startContainer instanceof Text) {
    text = range.startContainer.data.slice(0, range.startOffset).slice(-maxLength);
    step = adjacentTextNode(range.startContainer, 'backward', root, cache);
  } else {
    step = textAtElementBoundary(range.startContainer, range.startOffset, 'backward', root, cache);
  }

  let visited = 0;
  while (step && text.length < maxLength && visited++ < 2_000) {
    const separator = step.crossesBoundary ? textFlowBoundary : '';
    text = `${step.node.data}${separator}${text}`.slice(-maxLength);
    step = adjacentTextNode(step.node, 'backward', root, cache);
  }
  return text;
}

function collectAfterRange(
  range: Range,
  root: Node,
  maxLength: number,
  cache: WeakMap<Element, StyleInfo>,
): string {
  let text = '';
  let step: TextStep | undefined;
  if (range.endContainer instanceof Text) {
    text = range.endContainer.data.slice(range.endOffset, range.endContainer.length).slice(0, maxLength);
    step = adjacentTextNode(range.endContainer, 'forward', root, cache);
  } else {
    step = textAtElementBoundary(range.endContainer, range.endOffset, 'forward', root, cache);
  }

  let visited = 0;
  while (step && text.length < maxLength && visited++ < 2_000) {
    const separator = step.crossesBoundary ? textFlowBoundary : '';
    text = `${text}${separator}${step.node.data}`.slice(0, maxLength);
    step = adjacentTextNode(step.node, 'forward', root, cache);
  }
  return text;
}

function sliceAroundOffsets(text: string, start: number, end: number, maxLength: number) {
  if (text.length <= maxLength) return { text, start, end };
  const selectionLength = Math.max(0, end - start);
  if (selectionLength >= maxLength) {
    return { text: text.slice(start, start + maxLength), start: 0, end: maxLength };
  }
  const selectedLength = selectionLength;
  const remaining = maxLength - selectedLength;
  let sliceStart = Math.max(0, start - Math.floor(remaining / 2));
  let sliceEnd = Math.min(text.length, Math.max(end, start + selectedLength) + Math.ceil(remaining / 2));
  if (sliceEnd - sliceStart < maxLength) sliceStart = Math.max(0, sliceEnd - maxLength);
  if (sliceEnd - sliceStart < maxLength) sliceEnd = Math.min(text.length, sliceStart + maxLength);
  return {
    text: text.slice(sliceStart, sliceEnd),
    start: start - sliceStart,
    end: end - sliceStart,
  };
}

function cleanContextText(text: string): string {
  return normalizeSelectionText(text.replaceAll(textFlowBoundary, ' '));
}

function normalizeTextWithOffsets(text: string, start: number, end: number) {
  let normalized = '';
  let pendingSpace = false;
  let normalizedStart = 0;
  let normalizedEnd = 0;

  for (let index = 0; index <= text.length; index++) {
    const boundary = normalized.length + (pendingSpace && normalized ? 1 : 0);
    if (index === start) normalizedStart = boundary;
    if (index === end) normalizedEnd = boundary;
    if (index === text.length) break;

    const character = text[index]!;
    if (whitespaceCharacterPattern.test(character)) {
      if (normalized) pendingSpace = true;
      continue;
    }
    if (pendingSpace) normalized += ' ';
    pendingSpace = false;
    normalized += character;
  }

  return {
    text: normalized,
    start: Math.min(normalizedStart, normalized.length),
    end: Math.min(Math.max(normalizedEnd, normalizedStart), normalized.length),
  };
}

export function extractContextAroundRange(range: Range): SelectionTranslationRequest['context'] {
  if (!range.startContainer.isConnected || !range.endContainer.isConnected) {
    return { sentence: '', before: '', after: '', selectionStart: 0, selectionEnd: 0 };
  }

  const root = range.commonAncestorContainer.getRootNode();
  const cache = new WeakMap<Element, StyleInfo>();
  const scanLength = selectionTranslationLimits.context + selectionTranslationLimits.nearby;
  const selectedText = range.toString();
  const beforeText = collectBeforeRange(range, root, scanLength, cache);
  const afterText = collectAfterRange(range, root, scanLength, cache);
  const leadingWhitespace = selectedText.length - selectedText.trimStart().length;
  const trailingWhitespace = selectedText.length - selectedText.trimEnd().length;
  const selectedStart = beforeText.length + leadingWhitespace;
  const rawSelectionEnd = beforeText.length + selectedText.length;
  const selectedEnd = rawSelectionEnd - trailingWhitespace;
  const windowText = `${beforeText}${selectedText}${afterText}`;

  const flowStart = beforeText.lastIndexOf(textFlowBoundary) + 1;
  const nextBoundary = afterText.indexOf(textFlowBoundary);
  const flowEnd = nextBoundary < 0 ? windowText.length : rawSelectionEnd + nextBoundary;
  const flowText = windowText.slice(flowStart, flowEnd);
  const selectionStartInFlow = selectedStart - flowStart;
  const selectionEndInFlow = selectedEnd - flowStart;
  const segments = Array.from(new Intl.Segmenter(undefined, { granularity: 'sentence' }).segment(flowText));
  const overlapping = segments.filter(part => {
    const partEnd = part.index + part.segment.length;
    return partEnd > selectionStartInFlow && part.index < selectionEndInFlow;
  });

  const sentenceStart = overlapping[0]?.index ?? 0;
  const lastSegment = overlapping.at(-1);
  const sentenceEnd = lastSegment ? lastSegment.index + lastSegment.segment.length : flowText.length;
  const sentenceSlice = sliceAroundOffsets(
    flowText.slice(sentenceStart, sentenceEnd),
    selectionStartInFlow - sentenceStart,
    selectionEndInFlow - sentenceStart,
    selectionTranslationLimits.context,
  );
  const sentence = normalizeTextWithOffsets(
    sentenceSlice.text,
    sentenceSlice.start,
    sentenceSlice.end,
  );
  const absoluteSentenceStart = flowStart + sentenceStart;
  const absoluteSentenceEnd = flowStart + sentenceEnd;

  return {
    sentence: sentence.text,
    before: cleanContextText(windowText.slice(
      Math.max(0, absoluteSentenceStart - selectionTranslationLimits.nearby),
      absoluteSentenceStart,
    )),
    after: cleanContextText(windowText.slice(
      absoluteSentenceEnd,
      absoluteSentenceEnd + selectionTranslationLimits.nearby,
    )),
    selectionStart: sentence.start,
    selectionEnd: sentence.end,
  };
}

export function buildSelectionTranslationRequest(
  text: string,
  targetLanguage: TranslationLanguageCode,
  savedRange?: Range,
): SelectionTranslationRequest {
  const selectionText = normalizeSelectionText(text);
  const range = findLiveSelectionRange(text, savedRange);
  const context = range
    ? extractContextAroundRange(range)
    : { sentence: '', before: '', after: '', selectionStart: 0, selectionEnd: 0 };

  return {
    targetLanguage,
    pageContext: {
      title: normalizeSelectionText(document.title).slice(0, selectionTranslationLimits.title),
      domain: window.location.hostname.slice(0, selectionTranslationLimits.domain),
    },
    // 后台根据可信术语库和实际页面域名覆盖
    terminology: [],
    context,
    selection: {
      ...classifySelection(text),
      text: selectionText,
    },
  };
}
