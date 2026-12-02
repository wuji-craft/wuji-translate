// 翻译分段
import type { detectDomDisplay } from './classify';
import type { LiveTimerBinding } from './live-timer';
import { classifyElement, controlBoundarySelector, inlineContentSelector, proseContentSelector, skippedBoundarySelector } from './content-policy';

type Scope = Pick<ReturnType<typeof detectDomDisplay>, 'isBoundary' | 'canScan' | 'displayFor'>
  & Partial<Pick<ReturnType<typeof detectDomDisplay>, 'siteParagraphFor' | 'onlySiteParagraphs' | 'isSiteNavigation' | 'isExcluded'>>;
type SegmentNode = Text | Element;

interface Piece {
  node: SegmentNode;
  offset: number;
  start: number;
  length: number;
}

interface Cut {
  at: number;
  probe: Piece[];
  resolved?: number;
}

export interface SegmentCandidate {
  order: number;
  anchor: Element;
  root: Element;
  target: Element;
  range: Range;
  pieces: Piece[];
  start: Cut;
  end: Cut;
  resolved: boolean;
  siteParagraph?: boolean;
  group?: SegmentGroup;
}

export interface SegmentGroup {
  candidates: SegmentCandidate[];
  sealed: boolean;
  complete?: TranslationSegment;
  originals?: TranslationSegment[];
}

export interface SegmentSource {
  node: Text | Element;
  parent: Element | null;
  value: string;
  start: number;
  whole: boolean;
  slot: number;
}

export interface SegmentInline {
  element: Element;
  parent: Element | null;
  href: string | null;
  ornament?: boolean;
}

export interface TranslationSegment {
  id: string;
  range: Range;
  original: string;
  text: string;
  display: 'bilingual' | 'translationOnly';
  inline: Map<number, SegmentInline>;
  sources: SegmentSource[];
  root: Element;
  rootParent: Element | null;
  anchor: Element;
  anchorParent: Element | null;
  liveTimer?: LiveTimerBinding;
  autoUpdate?: boolean;
  siteParagraphText?: string;
  fragment?: { group: SegmentGroup; index: number };
  isExcluded?: (element: Element) => boolean;
}

export type SegmentFilterReason = 'noTranslatableText' | 'standaloneAddress' | 'contentChanged' | 'overBudget';
type SegmentExtraction = { segment: TranslationSegment } | { reason: SegmentFilterReason };

export function isIgnoredSegmentElement(element: Element): boolean {
  return !!element.closest(skippedBoundarySelector);
}
const inlineDisplays = new Set(['inline', 'contents', 'ruby', 'ruby-base', 'ruby-text']);
const proseInlineDisplays = new Set(['inline-block', 'inline-flex', 'inline-grid', 'inline flow-root', 'inline flex', 'inline grid']);
const siteParagraphExcluded = `${controlBoundarySelector}, nav, [role="navigation"], [role="toolbar"], video, audio, iframe, canvas`;
const segmentUnits = 600;
const boundaryLookback = 100;
const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const words = new Intl.Segmenter(undefined, { granularity: 'word' });
const sentences = new Intl.Segmenter(undefined, { granularity: 'sentence' });

function slicePiece(piece: Piece, from: number, to: number): Piece | undefined {
  const offset = Math.max(piece.offset, from);
  const end = Math.min(piece.offset + piece.length, to);
  if (end <= offset) return;
  return { node: piece.node, offset, start: piece.start + offset - piece.offset, length: end - offset };
}

function setRange(range: Range, pieces: readonly Piece[]) {
  const first = pieces[0]!;
  const last = pieces.at(-1)!;
  if (first.node instanceof Text) range.setStart(first.node, first.start);
  else range.setStartBefore(first.node);
  if (last.node instanceof Text) range.setEnd(last.node, last.start + last.length);
  else range.setEndAfter(last.node);
}

function resolveCut(cut: Cut): number {
  if (cut.resolved !== undefined) return cut.resolved;
  if (!cut.probe.length) return cut.at;

  const probeStart = cut.probe[0]!.offset;
  const text = cut.probe.map(piece => piece.node instanceof Text
    ? piece.node.substringData(piece.start, piece.length) : '\uFFFC').join('');
  const limit = cut.at - probeStart;
  const floor = Math.floor(limit / 2);
  let sentenceEnd = 0;
  let wordEnd = 0;
  let graphemeEnd = 0;
  for (const { index, segment } of sentences.segment(text)) {
    const end = index + segment.length;
    if (end <= limit && /[.!?。！？…]["'”’»）)\]】」』]*\s*$/u.test(segment)) sentenceEnd = end;
  }
  for (const { index } of words.segment(text)) {
    if (index <= limit) wordEnd = index;
  }
  for (const { index, segment } of graphemes.segment(text)) {
    const end = index + segment.length;
    if (end <= limit) graphemeEnd = end;
  }

  cut.resolved = probeStart + (sentenceEnd > 0
    ? sentenceEnd : wordEnd >= floor && wordEnd > 0 ? wordEnd : graphemeEnd);
  cut.probe = [];
  return cut.resolved;
}

export function resolveSegmentRange(candidate: SegmentCandidate): boolean {
  if (candidate.resolved) return true;
  if (candidate.pieces.some(({ node, start, length }) => !node.isConnected
    || !candidate.anchor.contains(node) || (node instanceof Text && start + length > node.length))) return false;
  const from = resolveCut(candidate.start);
  const to = resolveCut(candidate.end);
  const pieces = candidate.pieces.flatMap(piece => slicePiece(piece, from, to) ?? []);
  if (!pieces.length) return false;
  setRange(candidate.range, pieces);
  candidate.pieces = pieces;
  candidate.resolved = true;
  return true;
}

export function* discoverSegments(
  scanRoot: Element, scope: Scope, includeText?: (parent: Element) => boolean,
): Generator<SegmentCandidate | undefined> {
  const document = scanRoot.ownerDocument;
  const view = document.defaultView!;
  let order = 0;
  let pieces: Piece[] = [];
  let offset = 0;
  let start: Cut = { at: 0, probe: [] };
  const boundaries: Element[] = [];
  let siteParagraph: Element | undefined;
  let group: SegmentGroup = { candidates: [], sealed: false };

  function flush(end: Cut): SegmentCandidate | undefined {
    const current = group;
    const boundary = !end.probe.length;
    if (boundary) group = { candidates: [], sealed: false };
    if (offset === start.at) {
      if (boundary) sealSegmentGroup(current, scope);
      return;
    }
    const candidatePieces = pieces;
    const prior = start;
    pieces = end.probe.flatMap(piece => slicePiece(piece, 0, end.at) ?? []);
    start = end;
    if (candidatePieces.some(piece => !piece.node.isConnected)) return;
    const range = document.createRange();
    setRange(range, candidatePieces);
    const container = range.commonAncestorContainer;
    const anchor = siteParagraph ?? (container instanceof Element ? container : container.parentElement);
    if (!anchor) return;
    let target = anchor;
    while (target.parentElement && view.getComputedStyle(target).display === 'contents') {
      target = target.parentElement;
    }
    const root = boundaries.at(-1) ?? scanRoot;
    const candidate: SegmentCandidate = { order: ++order, anchor, root, target, range, pieces: candidatePieces, start: prior, end, resolved: false,
      siteParagraph: !!siteParagraph, group: current };
    current.candidates.push(candidate);
    if (boundary) sealSegmentGroup(current, scope);
    return candidate;
  }

  function* append(node: SegmentNode, length: number): Generator<SegmentCandidate | undefined> {
    if (siteParagraph) {
      pieces.push({ node, offset, start: 0, length });
      offset += length;
      return;
    }
    let cursor = 0;
    while (cursor < length) {
      if (offset - start.at === segmentUnits) {
        const probe = pieces.flatMap(piece => slicePiece(piece, offset - boundaryLookback, offset) ?? []);
        // 向后取少量边界字符
        if (node instanceof Text) probe.push({ node, offset, start: cursor, length: Math.min(8, length - cursor) });
        yield flush({ at: offset, probe });
      }
      const count = Math.min(length - cursor, segmentUnits - (offset - start.at));
      pieces.push({ node, offset, start: cursor, length: count });
      cursor += count;
      offset += count;
    }
  }

  let node: Node = scanRoot;
  let entering = true;
  for (;;) {
    if (entering) {
      let descend = true;
      if (node instanceof Element) {
        const role = classifyElement(node);
        if (!scope.canScan(node) || role === 'prune') {
          if (role === 'boundary') yield flush({ at: offset, probe: [] });
          descend = false;
        } else if (siteParagraph || (!includeText && scope.siteParagraphFor?.(node) === node)) {
          if (!siteParagraph) {
            yield flush({ at: offset, probe: [] });
            siteParagraph = node;
            boundaries.push(node);
            if (role === 'atom') {
              yield* append(node, 1);
              descend = false;
            }
          } else if (node.matches(`hr, ${skippedBoundarySelector}, ${siteParagraphExcluded}`)) {
            descend = false;
          } else if (node.localName === 'br' || role === 'atom' || (node.matches('a[href]')
            && /^@[A-Za-z0-9_]+$/u.test(node.textContent.trim()))) {
            yield* append(node, 1);
            descend = false;
          }
        } else if (node.matches(`br, hr, ${skippedBoundarySelector}`)) {
          yield flush({ at: offset, probe: [] });
          descend = false;
        } else if (!scope.onlySiteParagraphs || scope.isSiteNavigation?.(node)) {
          const display = view.getComputedStyle(node).display;
          const inlineProse = node.matches(proseContentSelector) && (proseInlineDisplays.has(display)
            || (display === 'block' && node.parentElement?.matches(inlineContentSelector)
              && ['inline-flex', 'inline-grid', 'inline flex', 'inline grid']
                .includes(view.getComputedStyle(node.parentElement).display)));
          if (role !== 'ornament' && ((!inlineDisplays.has(display) && !inlineProse) || scope.isBoundary(node) || node.matches(controlBoundarySelector))) {
            yield flush({ at: offset, probe: [] });
            boundaries.push(node);
          }
          if (role === 'atom' || role === 'ornament') {
            if (!includeText || includeText(node)) yield* append(node, 1);
            else yield flush({ at: offset, probe: [] });
            descend = false;
          }
        }
      } else if (node instanceof Text && node.length) {
        const parent = node.parentElement;
        const allowed = !scope.onlySiteParagraphs || siteParagraph || (parent && scope.isSiteNavigation?.(parent));
        if (allowed && (!includeText || (parent && includeText(parent)))) yield* append(node, node.length);
        else yield flush({ at: offset, probe: [] });
      }
      yield undefined;
      if (descend && node.firstChild) {
        node = node.firstChild;
        continue;
      }
    }

    if (boundaries.at(-1) === node) {
      yield flush({ at: offset, probe: [] });
      boundaries.pop();
      if (node === siteParagraph) siteParagraph = undefined;
    }
    if (node === scanRoot) break;
    const sibling: Node | null = node.nextSibling;
    const parent: Node | null = node.parentNode;
    if (sibling) {
      node = sibling;
      entering = true;
    } else if (parent && scanRoot.contains(parent)) {
      node = parent;
      entering = false;
    } else {
      break;
    }
    yield undefined;
  }
  yield flush({ at: offset, probe: [] });
}

export function extractSegment(candidate: SegmentCandidate, id: string, scope: Scope, preserveText = false): SegmentExtraction {
  const inline = new Map<number, SegmentInline>();
  const sources: SegmentSource[] = [];
  let slot = 0;

  function rememberInline(element: Element): number {
    const index = inline.size + 1;
    inline.set(index, { element, parent: element.parentElement, href: element.getAttribute('href'), ornament: classifyElement(element) === 'ornament' });
    return index;
  }
  const open: Element[] = [];
  const openIds: number[] = [];
  const parts: string[] = [];
  const plain: string[] = [];
  const original: string[] = [];
  const { anchor, root, range, pieces } = candidate;

  if (!anchor.isConnected) return { reason: 'contentChanged' };
  for (const { node, start, length } of pieces) {
    if (!node.isConnected || !anchor.contains(node) || !range.intersectsNode(node)) {
      return { reason: 'contentChanged' };
    }
    const protectedNode = node instanceof Element;
    const ornament = protectedNode && classifyElement(node) === 'ornament';
    const ancestors: Element[] = [];
    for (let parent = node.parentElement; parent; parent = parent.parentElement) {
      if (!ornament && parent.matches(inlineContentSelector)) ancestors.push(parent);
      if (parent === root) break;
    }
    ancestors.reverse();

    let shared = 0;
    while (shared < open.length && open[shared] === ancestors[shared]) shared++;
    while (open.length > shared) {
      open.pop();
      parts.push(`[/${openIds.pop()}]`);
      slot++;
    }
    for (const element of ancestors.slice(shared)) {
      const index = rememberInline(element);
      open.push(element);
      openIds.push(index);
      parts.push(`[${index}]`);
      slot++;
    }
    if (protectedNode) {
      const index = rememberInline(node);
      parts.push(`[${index}/]`);
      const value = node.textContent ?? '';
      original.push(node.localName === 'br' ? '\n' : inline.get(index)?.ornament ? '' : value);
      sources.push({ node, parent: node.parentElement, value, start: 0, whole: true, slot });
      slot++;
    } else {
      const text = node.substringData(start, length);
      sources.push({ node, parent: node.parentElement, value: text, start, whole: start === 0 && length === node.length, slot });
      plain.push(text);
      original.push(text);
      parts.push(text.replace(/\\|\[\/?\d+\/?\]/gu, '\\$&'));
    }
  }
  while (openIds.length) parts.push(`[/${openIds.pop()}]`);

  const translatable = plain.join('').trim();
  if (!preserveText && !/\p{L}/u.test(translatable)) return { reason: 'noTranslatableText' };
  if (!preserveText && /^(?:(?:[a-z][\w+.-]*:\/\/|www\.)\S+|[\w.+-]+@[\w.-]+\.[a-z]{2,})$/iu.test(translatable)) return { reason: 'standaloneAddress' };

  const firstParent = pieces[0]?.node.parentElement ?? anchor;
  const text = parts.join('').trim();
  if (candidate.siteParagraph && text.length > 3500) return { reason: 'overBudget' };
  return {
    segment: {
      id,
      range,
      original: original.join('').trim(),
      text,
      display: candidate.siteParagraph ? 'bilingual' : scope.displayFor(firstParent),
      inline,
      sources,
      root,
      rootParent: root.parentElement,
      isExcluded: scope.isExcluded,
      anchor,
      anchorParent: anchor.parentElement,
      siteParagraphText: candidate.siteParagraph ? root.textContent : undefined,
      fragment: candidate.group && candidate.group.candidates.length > 1
        ? { group: candidate.group, index: candidate.group.candidates.indexOf(candidate) } : undefined,
    },
  };
}

function sealSegmentGroup(group: SegmentGroup, scope: Scope) {
  group.sealed = true;
  if (group.candidates.length < 2) return;
  const pieces: Piece[] = [];
  for (const candidate of group.candidates) {
    if (!resolveSegmentRange(candidate)) return;
    for (const piece of candidate.pieces) {
      const previous = pieces.at(-1);
      if (previous?.node === piece.node && previous.start + previous.length === piece.start) {
        previous.length += piece.length;
      } else pieces.push({ ...piece });
    }
  }
  const first = group.candidates[0]!;
  const range = first.root.ownerDocument.createRange();
  setRange(range, pieces);
  const container = range.commonAncestorContainer;
  const anchor = container instanceof Element ? container : container.parentElement;
  if (!anchor) return;
  const result = extractSegment({ ...first, group: undefined, pieces, range, anchor }, '', scope);
  if ('segment' in result) group.complete = result.segment;
  group.originals = [];
  for (const candidate of group.candidates) {
    const original = extractSegment({ ...candidate, group: undefined }, '', scope, true);
    if (!('segment' in original)) return;
    group.originals.push(original.segment);
  }
}
