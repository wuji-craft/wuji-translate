// 段落编码和分批请求
import { browser } from 'wxt/browser';
import type { SegmentInline } from '@/features/page-translation/segments';
import { normalizeSelectionText } from '@/features/selection/context';
import type { TranslationLanguageCode } from '@/shared/languages';
import { pageBatchInputBudget, pageBatchViewportLimit, paragraphBatchPort, paragraphTitleLimit, type PageBatchItem, type ParagraphBatchEvent, type ParagraphPageContext } from '@/shared/page-batch';
import { estimatePageBatchTokens, pageBatchSystemEstimate, serializePageBatch } from '@/shared/page-batch-prompt';
import type { DetectedParagraph } from './detect-paragraph';

type Inline = SegmentInline & { preservedText?: string };
type Piece = { text: string; ancestors: Element[]; atom?: Element };
export interface ParagraphChunk {
  item: PageBatchItem;
  inline: Map<number, Inline>;
  separator: string;
}

const formatting = 'a, b, strong, i, em, u, s, mark, small, sub, sup, abbr, q, cite, del, ins, span';
const code = 'code, kbd, samp';
const sentences = new Intl.Segmenter(undefined, { granularity: 'sentence' });
const words = new Intl.Segmenter(undefined, { granularity: 'word' });
const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

function normalizeParagraphWhitespace(text: string, parent: Element | null): string {
  const style = parent?.ownerDocument.defaultView?.getComputedStyle(parent);
  if (style && (['preserve', 'preserve-breaks', 'break-spaces'].includes(style.whiteSpaceCollapse)
    || ['pre', 'pre-wrap', 'pre-line', 'break-spaces'].includes(style.whiteSpace))) {
    return text.replace(/\r\n?/gu, '\n').replace(/[^\S\n]+/gu, ' ');
  }
  return text.replace(/\s+/gu, ' ');
}

function encode(pieces: readonly Piece[], id: string): ParagraphChunk {
  const inline = new Map<number, Inline>();
  const stack: { element: Element; id: number }[] = [];
  const parts: string[] = [];
  function mark(element: Element, preservedText?: string) {
    const marker = inline.size + 1;
    inline.set(marker, { element, parent: element.parentElement, href: element.getAttribute('href'), preservedText });
    return marker;
  }
  for (const { text, ancestors, atom } of pieces) {
    let shared = 0;
    while (shared < stack.length && stack[shared]?.element === ancestors[shared]) shared++;
    while (stack.length > shared) parts.push(`[/${stack.pop()!.id}]`);
    for (const element of ancestors.slice(shared)) {
      const marker = mark(element);
      stack.push({ element, id: marker });
      parts.push(`[${marker}]`);
    }
    parts.push(atom ? `[${mark(atom, text)}/]` : text.replace(/\\|\[\/?\d+\/?\]/gu, '\\$&'));
  }
  while (stack.length) parts.push(`[/${stack.pop()!.id}]`);
  return { item: { id, text: parts.join('').trim() }, inline, separator: '' };
}

function fits(items: readonly PageBatchItem[], target: TranslationLanguageCode) {
  return items.length <= pageBatchViewportLimit && items.every(item => item.text.length <= 3500)
    && pageBatchSystemEstimate + estimatePageBatchTokens(serializePageBatch(target, items)) + 12 <= pageBatchInputBudget;
}

function readPageContext(paragraph: DetectedParagraph): ParagraphPageContext {
  const { owner, range } = paragraph;
  const context: ParagraphPageContext = {};
  const title = normalizeSelectionText(owner.ownerDocument.title).slice(0, paragraphTitleLimit);
  if (title) context.title = title;

  const section = owner.closest('section');
  const articleScope = 'article, main, [role="article"], [role="main"]';
  const scope = section ?? owner.closest(articleScope);
  const headings = scope?.querySelectorAll<HTMLElement>('h1, h2, h3, h4, h5, h6, [role="heading"]');
  if (!headings) return context;

  for (let index = headings.length - 1; index >= 0; index--) {
    const heading = headings.item(index);
    if (heading.closest('section') !== section
      || (!section && heading.closest(articleScope) !== scope)
      || heading.closest('nav, aside, footer, [hidden], [aria-hidden="true"]')
      || range.comparePoint(heading, heading.childNodes.length) !== -1
      || !heading.getClientRects().length
      || (heading.checkVisibility && !heading.checkVisibility({ visibilityProperty: true, opacityProperty: true }))) continue;
    const text = normalizeSelectionText(heading.innerText ?? heading.textContent ?? '').slice(0, paragraphTitleLimit);
    if (text) {
      context.section_heading = text;
      break;
    }
  }
  return context;
}

export function prepareParagraphRequest(paragraph: DetectedParagraph, target: TranslationLanguageCode) {
  const pieces: Piece[] = [];
  for (const part of paragraph.sourceParts) {
    const link = paragraph.preserveMentions && 'preserve' in part
      ? part.node.parentElement?.closest('a[href]') : null;
    const mention = link && paragraph.owner.contains(link) && /^@[A-Za-z0-9_]+$/u.test(link.textContent.trim())
      ? link : undefined;
    const previous = pieces.at(-1);
    if (mention && previous?.atom === mention) {
      previous.text += part.text;
      continue;
    }
    const atom = mention || ('preserve' in part && (part.preserve
      ? part.node.parentElement : part.node.parentElement?.closest(code) ?? undefined));
    const ancestors: Element[] = [];
    for (let parent = atom ? atom.parentElement : part.node.parentElement;
      parent && parent !== paragraph.owner; parent = parent.parentElement) {
      if (parent.matches(formatting)) ancestors.push(parent);
    }
    pieces.push({
      text: 'preserve' in part && !atom ? normalizeParagraphWhitespace(part.text, part.node.parentElement) : part.text,
      ancestors: ancestors.reverse(),
      atom: atom || undefined,
    });
  }

  function* units(piece: Piece): Generator<Piece> {
    if (piece.atom) { yield piece; return; }
    for (const { segment } of sentences.segment(piece.text)) {
      const next = { ...piece, text: segment };
      if (fits([encode([next], 'p999999').item], target)) { yield next; continue; }
      for (const { segment: word } of words.segment(segment)) {
        const unit = { ...piece, text: word };
        if (fits([encode([unit], 'p999999').item], target)) { yield unit; continue; }
        for (const { segment: character } of graphemes.segment(word)) yield { ...piece, text: character };
      }
    }
  }

  const chunks: ParagraphChunk[] = [];
  const whole = encode(pieces, 'p1');
  if (fits([whole.item], target)) {
    chunks.push(whole);
  } else {
    let group: Piece[] = [];
    let preceding = '';
    function commit() {
      const chunk = encode(group, `p${chunks.length + 1}`);
      if (!chunk.item.text) return;
      chunk.separator = /\n/u.test(preceding) || /^\s*\n/u.test(group[0]?.text ?? '') ? '\n'
        : preceding || /^\s/u.test(group[0]?.text ?? '') ? ' ' : '';
      chunks.push(chunk);
      preceding = group.at(-1)?.text.match(/\s+$/u)?.[0] ?? '';
    }
    for (const unit of pieces.flatMap(piece => Array.from(units(piece)))) {
      const id = `p${chunks.length + 1}`;
      if (!fits([encode([...group, unit], id).item], target)) {
        commit();
        group = [];
        if (!fits([encode([unit], `p${chunks.length + 1}`).item], target)) throw new Error('budget');
      }
      group.push(unit);
    }
    if (group.length) commit();
  }
  const batches: PageBatchItem[][] = [];
  for (const { item } of chunks) {
    const last = batches.at(-1);
    if (last && fits([...last, item], target)) last.push(item);
    else batches.push([item]);
  }

  const snapshot = paragraph.range.toString();
  const sources = paragraph.sourceParts.map(part => ({ ...part, parent: part.node.parentElement }));
  return {
    chunks, batches, pageContext: readPageContext(paragraph),
    isCurrent: () => paragraph.insertion.after.parentElement === paragraph.insertion.container
      && paragraph.range.startContainer.isConnected && paragraph.range.endContainer.isConnected
      && paragraph.range.toString() === snapshot
      && sources.every(part => part.node.isConnected && part.node.parentElement === part.parent
        && (!('preserve' in part) || part.node.data === part.text))
      && chunks.every(chunk => [...chunk.inline.values()].every(part => part.element.isConnected
        && part.element.parentElement === part.parent && part.element.getAttribute('href') === part.href)),
  };
}

export function createParagraphRequester(onInvalidated: () => void) {
  let port: ReturnType<typeof browser.runtime.connect> | undefined;
  function close() {
    const previous = port;
    port = undefined;
    previous?.disconnect();
  }
  function connect() {
    const opened = browser.runtime.connect({ name: paragraphBatchPort });
    opened.onDisconnect.addListener(() => { if (port === opened) port = undefined; });
    opened.onMessage.addListener((message: ParagraphBatchEvent) => {
      if (port === opened && message.type === 'invalidated') onInvalidated();
    });
    return opened;
  }

  async function request(batches: PageBatchItem[][], target: TranslationLanguageCode, signal: AbortSignal, pageContext: ParagraphPageContext) {
    const output = new Map<string, string>();
    for (const items of batches) {
      signal.throwIfAborted();
      const active = port ??= connect();
      const result = await new Promise<ParagraphBatchEvent>((resolve, reject) => {
        function cleanup() {
          signal.removeEventListener('abort', abort);
          active.onMessage.removeListener(receive);
          active.onDisconnect.removeListener(disconnect);
        }
        function receive(event: ParagraphBatchEvent) { cleanup(); resolve(event); }
        function disconnect() { cleanup(); reject(new Error('network')); }
        function abort() { cleanup(); close(); reject(signal.reason); }
        active.onMessage.addListener(receive);
        active.onDisconnect.addListener(disconnect);
        signal.addEventListener('abort', abort, { once: true });
        try { active.postMessage({ items, target, pageContext }); }
        catch (error) { cleanup(); reject(error); }
      });
      signal.throwIfAborted();
      if (result.type !== 'completed') throw new Error(result.type === 'failed' ? result.error : 'settings-changed');
      if (result.result.missingIds.length) throw new Error(result.result.error ?? 'invalid-response');
      for (const { id, translation } of result.result.items) output.set(id, translation);
    }
    return output;
  }
  return { request, close };
}
