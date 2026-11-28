// 段落悬停检测
import { shallowRef } from 'vue';
import { getTranslationTriggerPosition } from '@/shared/translation-trigger-position';
import type { TranslationLanguageCode } from '@/shared/languages';
import { detectParagraph, type DetectedParagraph } from './detect-paragraph';
import { createParagraphRequester, prepareParagraphRequest } from './paragraph-request';
import { mountParagraphResult, restoreParagraphInline } from './paragraph-result';
import { hasOtherTranslation, pageTranslationRenderedEvent, translationOverlapEvent, translationSourcesOverlap, type TranslationOverlapQuery, type TranslationSourceRange } from '@/shared/page-batch';

function paragraphSources(paragraph: DetectedParagraph): TranslationSourceRange[] {
  return paragraph.sourceParts.flatMap(part => {
    const node = part.node;
    if (!(node instanceof Text) || !paragraph.range.intersectsNode(node)) return [];
    const start = node === paragraph.range.startContainer ? paragraph.range.startOffset : 0;
    const end = node === paragraph.range.endContainer ? paragraph.range.endOffset : node.length;
    return end > start ? [{ node, parent: node.parentElement, start, value: part.text.slice(start, end) }] : [];
  });
}

function hasPageTranslation(paragraph: DetectedParagraph): boolean {
  return hasOtherTranslation(paragraph.owner.ownerDocument, 'paragraph', paragraphSources(paragraph));
}

export function createParagraphSession(onTranslate: (paragraph: DetectedParagraph) => void) {
  const trigger = shallowRef<{ paragraph: DetectedParagraph; snapshot: string; x: number; y: number; enteredAt?: number }>();
  let pending: AbortController | undefined;
  let hoverTimer: ReturnType<typeof setTimeout> | undefined;
  let hideTimer: ReturnType<typeof setTimeout> | undefined;

  function cancelDetection() {
    clearTimeout(hoverTimer);
    pending?.abort();
    pending = undefined;
  }

  function clear() {
    cancelDetection();
    clearTimeout(hideTimer);
    hideTimer = undefined;
    trigger.value = undefined;
  }

  function keepVisible() {
    cancelDetection();
    clearTimeout(hideTimer);
    hideTimer = undefined;
  }

  function locate(paragraph: DetectedParagraph) {
    // 贴合末行右边缘
    return Array.from(paragraph.range.getClientRects())
      .filter(line => line.width > 0 && line.height > 0 && line.bottom > 0 && line.top < window.innerHeight
        && line.right > 0 && line.left < window.innerWidth)
      .reduce<DOMRect | undefined>((last, line) => !last || line.bottom > last.bottom + 2
        || (Math.abs(line.bottom - last.bottom) <= 2 && line.right > last.right) ? line : last, undefined);
  }

  function reposition() {
    const current = trigger.value;
    if (!current) return;
    const rect = locate(current.paragraph);
    trigger.value = { ...current, ...(rect ? getTranslationTriggerPosition(rect) : {}) };
  }

  async function detect(x: number, y: number, target: TranslationLanguageCode, enteredAt?: number) {
    const request = new AbortController();
    pending = request;
    const paragraph = await detectParagraph(document, { x, y }, target, request.signal);
    if (request.signal.aborted || pending !== request) return;
    pending = undefined;
    if (!paragraph || hasPageTranslation(paragraph)) { clear(); return; }

    const rect = locate(paragraph);
    if (!rect) return;
    clearTimeout(hideTimer);
    hideTimer = undefined;
    trigger.value = {
      paragraph,
      snapshot: paragraph.range.toString(),
      enteredAt,
      ...getTranslationTriggerPosition(rect),
    };
  }

  function pointAt(x: number, y: number, target: TranslationLanguageCode, delay = 180) {
    cancelDetection();
    const current = trigger.value;
    if (current) {
      const rect = current.paragraph.range.getBoundingClientRect();
      // 保留短行末尾空白
      const inParagraph = rect.width > 0 && rect.height > 0
        && x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
      const nearTrigger = Math.abs(x - current.x) <= 18 && Math.abs(y - current.y) <= 18;
      if (inParagraph || nearTrigger) {
        keepVisible();
        return;
      }
    }
    if (current && hideTimer === undefined) hideTimer = setTimeout(() => {
      hideTimer = undefined;
      trigger.value = undefined;
    }, 300);
    const enteredAt = delay ? performance.now() : undefined;
    hoverTimer = setTimeout(() => {
      void detect(x, y, target, enteredAt).catch(() => { /* 网页检测失败时跳过 */ });
    }, delay);
  }

  function activate() {
    const current = trigger.value;
    clear();
    if (!current) return;
    const { paragraph, snapshot } = current;
    if (paragraph.range.startContainer.isConnected && paragraph.range.endContainer.isConnected
      && paragraph.range.toString() === snapshot
      && paragraph.insertion.after.parentElement === paragraph.insertion.container
      && !hasPageTranslation(paragraph)) onTranslate(paragraph);
  }

  function onPageRendered() {
    const paragraph = trigger.value?.paragraph;
    if (paragraph && hasPageTranslation(paragraph)) clear();
  }
  document.addEventListener(pageTranslationRenderedEvent, onPageRendered);

  return {
    trigger, clear, keepVisible, pointAt, activate, reposition,
    dispose() { document.removeEventListener(pageTranslationRenderedEvent, onPageRendered); clear(); },
  };
}

export function createParagraphTranslations(getCopy: () => Parameters<typeof mountParagraphResult>[1]) {
  type Result = {
    paragraph: DetectedParagraph;
    request?: ReturnType<typeof prepareParagraphRequest>;
    snapshot: string;
    view: ReturnType<typeof mountParagraphResult>;
    target: TranslationLanguageCode;
    complete: boolean;
    element: ChildNode;
  };
  const cards = new Set<Result>();
  const pendingCards = new Map<Result, AbortController>();
  let queue = Promise.resolve();
  const requester = createParagraphRequester(clear);
  const observer = new MutationObserver(records => {
    for (const card of cards) {
      const { owner, insertion } = card.paragraph;
      const affected = !owner.isConnected || records.some(({ target }) => owner.contains(target) || target === insertion.container);
      if (affected && !isCurrent(card)) remove(card);
    }
  });

  function isCurrent(card: Result) {
    const { range, insertion } = card.paragraph;
    return card.element.isConnected && (card.request?.isCurrent() ?? (range.startContainer.isConnected && range.endContainer.isConnected
      && range.toString() === card.snapshot && insertion.after.parentElement === insertion.container));
  }

  function canTranslate(card: Result): boolean {
    return isCurrent(card) && !hasPageTranslation(card.paragraph) && !hasParagraphTranslation(card.paragraph, card);
  }

  function remove(card: Result) {
    const controller = pendingCards.get(card);
    pendingCards.delete(card);
    controller?.abort();
    cards.delete(card);
    card.view.remove();
    if (!cards.size) observer.disconnect();
  }

  function clear() {
    for (const card of cards) remove(card);
    requester.close();
  }

  function translate(card: Result) {
    if (pendingCards.has(card)) { card.view.reopen(); return; }
    if (!canTranslate(card)) { remove(card); return; }
    const controller = new AbortController();
    pendingCards.set(card, controller);
    card.view.loading();
    queue = queue.then(async () => {
      if (controller.signal.aborted) return;
      try {
        if (!canTranslate(card)) { remove(card); return; }
        const request = card.request ??= prepareParagraphRequest(card.paragraph, card.target);
        const results = await requester.request(request.batches, card.target, controller.signal, request.pageContext);
        if (controller.signal.aborted) return;
        if (!canTranslate(card)) { remove(card); return; }
        card.view.present(restoreParagraphInline(card.paragraph.owner.ownerDocument, request.chunks, results));
        card.complete = true;
      } catch (error) {
        if (!controller.signal.aborted) {
          if (!canTranslate(card)) remove(card);
          else card.view.failed(error instanceof Error && error.message === 'auth');
        }
      } finally {
        if (pendingCards.get(card) === controller) pendingCards.delete(card);
      }
    });
  }

  function activate(paragraph: DetectedParagraph, target: TranslationLanguageCode) {
    const range = paragraph.range;
    const previous = [...cards].find(card => card.target === target
      && card.paragraph.range.startContainer === range.startContainer && card.paragraph.range.startOffset === range.startOffset
      && card.paragraph.range.endContainer === range.endContainer && card.paragraph.range.endOffset === range.endOffset);
    if (previous && isCurrent(previous)) {
      if (previous.complete) previous.view.reopen();
      else translate(previous);
      return;
    }
    if (previous) remove(previous);
    if (hasPageTranslation(paragraph) || hasParagraphTranslation(paragraph)) return;
    const view = mountParagraphResult(paragraph, getCopy(), () => translate(card), () => {
      if (pendingCards.has(card)) remove(card);
    });
    const card: Result = { paragraph, target, view, snapshot: range.toString(), complete: false,
      element: paragraph.insertion.after.nextSibling! };
    cards.add(card);
    observer.observe(paragraph.owner.ownerDocument.body, { childList: true, characterData: true, subtree: true, attributes: true, attributeFilter: ['href'] });
    translate(card);
  }

  function hasParagraphTranslation(paragraph: DetectedParagraph, except?: Result): boolean {
    const sources = paragraphSources(paragraph);
    return [...cards].some(card => card !== except && card.complete && isCurrent(card)
      && translationSourcesOverlap(sources, paragraphSources(card.paragraph)));
  }

  function onOverlapQuery(event: Event) {
    const query = (event as CustomEvent<TranslationOverlapQuery>).detail;
    if (query?.owner !== 'page' || query.overlaps || !Array.isArray(query.sources)) return;
    query.overlaps = [...cards].some(card => card.complete && isCurrent(card)
      && translationSourcesOverlap(query.sources, paragraphSources(card.paragraph)));
  }

  function onPageRendered() {
    for (const card of cards) {
      if (hasPageTranslation(card.paragraph)) remove(card);
    }
  }

  document.addEventListener(translationOverlapEvent, onOverlapQuery);
  document.addEventListener(pageTranslationRenderedEvent, onPageRendered);
  return {
    activate, clear,
    dispose() {
      document.removeEventListener(translationOverlapEvent, onOverlapQuery);
      document.removeEventListener(pageTranslationRenderedEvent, onPageRendered);
      clear();
    },
  };
}
