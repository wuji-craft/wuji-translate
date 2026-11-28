import { createAutoUpdatePrompt, READING_ACTIVE_MS, type AutoUpdateChoice, type AutoUpdateCopy } from './auto-update-guard';
import { browser } from 'wxt/browser';
import { translationOverlapEvent, type TranslationOverlapQuery, pageRouteKey, pageSessionPort, pagePillPositionMessage, type PageBatchError, type PageBatchTranslation, type PageSessionEvent, type PageSessionStatus, type PageTranslationMode } from '@/shared/page-batch';
import type { DisplayMode } from '@/shared/settings.types';
import type { TranslationSegment } from './segments';
import { createSegmentResults } from './segment-results';
import { detectDomDisplay, getSitePageDisplayMode, isOverviewText } from './classify';
import type { BatchSample } from './batch-planner';
import { canApplyPageSegment, createPageTranslationRenderer } from './render-translation';
import { createStatusPill } from './status-pill';
import { previewViewportQueue, type QueueControls } from './viewport-queue';

const batchErrors = new Set<PageBatchError>(['refused', 'invalid-response', 'budget']);

const readingInputMs = 900;
const readingInertiaMs = 4000;
const readingDistancePx = 120;
const readingViewportRatio = 0.2;

export function createReadingActivityTracker(document: Document, progress: (at: number) => void) {
  const view = document.defaultView;
  if (!view) return { dispose() {} };
  const events = new AbortController();
  type Intent = { anchor: number; direction: number; inputAt: number; motionAt: number };
  let intents = new WeakMap<Element, Intent>();
  let touch: { x: number; y: number } | undefined;
  let scrollbar: Element | undefined;
  const root = () => document.scrollingElement;

  function remember(target: EventTarget | null, direction: number) {
    if (!direction || document.visibilityState === 'hidden') return;
    const now = Date.now();
    const start = target instanceof Element ? target : root();
    for (let element = start; element; element = element.parentElement) {
      if (element !== root() && (element.scrollHeight <= element.clientHeight
        || !/^(auto|scroll|overlay)$/u.test(view!.getComputedStyle(element).overflowY))) continue;
      const previous = intents.get(element);
      intents.set(element, previous && previous.direction === direction && now - previous.inputAt < readingInputMs
        ? { ...previous, inputAt: now }
        : { anchor: element.scrollTop, direction, inputAt: now, motionAt: now });
    }
  }

  function onWheel(event: WheelEvent) {
    if (event.isTrusted && !event.ctrlKey && Math.abs(event.deltaY) > Math.abs(event.deltaX)) {
      remember(event.target, Math.sign(event.deltaY));
    }
  }

  function onKey(event: KeyboardEvent) {
    if (!event.isTrusted || event.ctrlKey || event.metaKey || event.altKey) return;
    const target = event.target;
    if (target instanceof Element && target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"], [role="slider"], [role="listbox"], [role="menu"], [role="tree"], [role="grid"]')) return;
    if (event.key === ' ' && target instanceof Element && target.closest('button, a, [role="button"]')) return;
    const direction = ['ArrowDown', 'PageDown', 'End'].includes(event.key) ? 1
      : ['ArrowUp', 'PageUp', 'Home'].includes(event.key) ? -1
        : event.key === ' ' ? (event.shiftKey ? -1 : 1) : 0;
    remember(target, direction);
  }

  function onTouch(event: TouchEvent) {
    if (!event.isTrusted) return;
    const point = event.touches.length === 1 ? event.touches[0] : undefined;
    if (point && touch && event.type === 'touchmove') {
      const dy = touch.y - point.clientY;
      if (Math.abs(dy) > Math.abs(touch.x - point.clientX)) remember(event.target, Math.sign(dy));
    }
    touch = point ? { x: point.clientX, y: point.clientY } : undefined;
  }

  function onPointer(event: PointerEvent) {
    if (!event.isTrusted || event.pointerType !== 'mouse') return;
    if (event.type === 'pointerup' || event.type === 'pointercancel') {
      scrollbar = undefined;
      return;
    }
    if (event.type === 'pointerdown') {
      scrollbar = undefined;
      const element = event.target === document || event.target === document.documentElement || event.target === document.body ? root() : event.target;
      if (!(element instanceof Element)) return;
      const rect = element.getBoundingClientRect();
      const isRoot = element === root();
      const left = isRoot ? 0 : rect.left + element.clientLeft;
      const right = left + element.clientWidth;
      if ((event.clientX < left || event.clientX >= right) && element.scrollHeight > element.clientHeight) {
        scrollbar = element;
      }
    }
    if (scrollbar) {
      // 拖动方向由位移确定
      const now = Date.now();
      const previous = intents.get(scrollbar);
      intents.set(scrollbar, previous && now - previous.inputAt < readingInputMs
        ? { ...previous, inputAt: now }
        : { anchor: scrollbar.scrollTop, direction: 0, inputAt: now, motionAt: now });
    }
  }

  function onScroll(event: Event) {
    if (document.visibilityState === 'hidden') return;
    const element = event.target === document ? root() : event.target;
    if (!(element instanceof Element)) return;
    const intent = intents.get(element);
    const now = Date.now();
    if (!intent || now - intent.inputAt > readingInertiaMs || now - intent.motionAt > READING_ACTIVE_MS) return;
    const distance = element.scrollTop - intent.anchor;
    if (intent.direction && distance * intent.direction < 0) return;
    intent.motionAt = now;
    const height = element === root() ? view!.innerHeight : element.clientHeight;
    if (height <= 0 || Math.abs(distance) < Math.min(readingDistancePx, height * readingViewportRatio)) return;
    intent.anchor = element.scrollTop;
    progress(now);
  }

  function clear() {
    intents = new WeakMap();
    touch = undefined;
    scrollbar = undefined;
  }

  const options = { capture: true, passive: true, signal: events.signal };
  document.addEventListener('wheel', onWheel, options);
  document.addEventListener('keydown', onKey, options);
  for (const name of ['touchstart', 'touchmove', 'touchend', 'touchcancel'] as const) document.addEventListener(name, onTouch, options);
  for (const name of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel'] as const) document.addEventListener(name, onPointer, options);
  document.addEventListener('scroll', onScroll, options);
  document.addEventListener('visibilitychange', clear, { signal: events.signal });
  view.addEventListener('blur', clear, { signal: events.signal });
  return { dispose() { events.abort(); clear(); } };
}

export function startPageSession(
  document: Document, displayMode: DisplayMode = 'bilingual', mode: PageTranslationMode = 'full',
) {
  const overview = mode === 'overview';
  const siteDisplayMode = getSitePageDisplayMode(document);
  displayMode = siteDisplayMode ?? (overview ? 'translation-only' : displayMode);
  const route = pageRouteKey(document.location.href);
  const sessionPortName = `${pageSessionPort}:${Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('')}`;
  const blockedAuto = new Map<Element, TranslationSegment>();
  let autoUpdateStopped = false;
  let autoUpdateCopy: AutoUpdateCopy | undefined;
  let requestedChoice: AutoUpdateChoice | undefined;
  const prompt = createAutoUpdatePrompt(document, choice => {
    if (!checkRoute()) return false;
    requestedChoice = choice;
    if (!port) {
      connect();
      return true;
    }
    return sendAutoUpdateChoice();
  });
  const renderer = createPageTranslationRenderer((node, before, after) => queue?.noteTextWrite(node, before, after));
  const bodyResults = new Map<string, { segment: TranslationSegment; result: PageBatchTranslation }>();
  const deferred = new Map<string, TranslationSegment>();
  const segmentResults = createSegmentResults();
  let status: Pick<PageSessionStatus, 'state' | 'error'> = { state: 'starting' };
  let bodyApplied = 0;
  let bodySkipped = 0;
  let navigationApplied = 0;
  let skipped = 0;
  let queue: QueueControls | undefined;
  let pending: BatchSample | undefined;
  let port: ReturnType<typeof browser.runtime.connect> | undefined;
  let settingsKey: string | undefined;
  let heartbeat: number | undefined;
  let pill: ReturnType<typeof createStatusPill> | undefined;
  let connectionReady = false;
  let stoppedFailure: NonNullable<PageSessionStatus['error']> | undefined;
  let batchSent = false;
  let batchCompleted = false;
  let readingTracker: ReturnType<typeof createReadingActivityTracker> | undefined;
  let readingAt = 0;

  function sendReadingProgress() {
    if (status.state === 'stopped' || !port || !connectionReady || autoUpdateStopped
      || requestedChoice || Date.now() - readingAt >= READING_ACTIVE_MS) return;
    try {
      port.postMessage({ type: 'reading-progress', at: readingAt });
    } catch {
      // 重连后同步状态
    }
  }

  function resumeAutoUpdates() {
    prompt.clear();
    if (queue) {
      queue.requeue([...blockedAuto.values()].filter(queue.isCurrent));
      queue.refreshViewport();
    }
    blockedAuto.clear();
  }

  function waitForContent() {
    status = { ...status, state: 'waiting' };
    if (!overview) pill?.show('enabled', batchCompleted);
  }

  function stopTranslation() {
    if (!checkRoute() || status.state === 'stopped') return;
    status = { state: 'stopped' };
    prompt.clear();
    queue?.setDispatchEnabled(false);
    queue?.setPaused(true);
    pill?.show('stopped');
  }

  function activateQueue() {
    if (!queue || status.state === 'stopped') return;
    queue.setDispatchEnabled(false);
    queue.setPaused(false);

    if (batchSent) {
      status = { ...status, state: 'translating' };
      pill?.show('translating');
      return;
    }
    if (!connectionReady) {
      status = { ...status, state: 'starting' };
      pill?.show('identifying');
      if (!port) connect();
      return;
    }
    if (pending) {
      sendBatch();
      return;
    }
    waitForContent();
    queue.setDispatchEnabled(true);
  }

  function resume() {
    if (!checkRoute() || status.state !== 'stopped') return;
    status = { ...status, state: 'starting' };

    if (stoppedFailure) {
      const error = stoppedFailure;
      stoppedFailure = undefined;
      fail(error);
      return;
    }
    if (queue && pending && !batchSent) {
      const batch = pending;
      pending = undefined;
      skipped += queue.requeue(batch.items);
    }
    if (queue && deferred.size) {
      const segments = [...deferred.values()];
      deferred.clear();
      skipped += queue.requeue(segments.filter(canQueue));
    }
    if (queue) activateQueue();
    else {
      pill?.show('identifying');
      if (!port) connect();
    }
    if (blockedAuto.size && !autoUpdateStopped && !requestedChoice && autoUpdateCopy) {
      prompt.show(autoUpdateCopy);
      sendReadingProgress();
    }
  }

  function sendAutoUpdateChoice(): boolean {
    if (!port || !requestedChoice) return false;
    try {
      port.postMessage(`auto-update:${requestedChoice}`);
      return true;
    } catch {
      requestedChoice = undefined;
      return false;
    }
  }

  function clearHeartbeat() {
    if (heartbeat !== undefined) document.defaultView?.clearInterval(heartbeat);
    heartbeat = undefined;
  }

  function halt() {
    readingTracker?.dispose();
    readingTracker = undefined;
    prompt.clear();
    requestedChoice = undefined;
    blockedAuto.clear();
    segmentResults.clear();
    queue?.dispose();
    queue = undefined;
    pending = undefined;
    batchSent = false;
    connectionReady = false;
    stoppedFailure = undefined;
    clearHeartbeat();
    const connection = port;
    port = undefined;
    try {
      connection?.disconnect();
    } catch {
      // 扩展重载后端口可能已断开
    }
  }

  function stop() {
    document.removeEventListener(translationOverlapEvent, onOverlapQuery);
    pill?.clear();
    halt();
    renderer.restore();
    bodyResults.clear();
    deferred.clear();
    status = { state: 'idle' };
  }

  function checkRoute(url = document.location.href): boolean {
    if (status.state === 'idle') return false;
    if (pageRouteKey(url) === route) return true;
    stop();
    return false;
  }

  function fail(error: NonNullable<PageSessionStatus['error']>) {
    if (status.state === 'stopped') {
      stoppedFailure = error;
      status = { ...status, error };
      clearHeartbeat();
      return;
    }
    status = { ...status, state: 'failed', error };
    pill?.show(error === 'auth' ? 'auth' : 'paused');
    halt();
    const liveIds = [...bodyResults.values()].filter(({ segment }) => segment.liveTimer).map(({ segment }) => segment.id);
    renderer.restore(liveIds);
    for (const id of liveIds) bodyResults.delete(id);
  }

  function canQueue(segment: TranslationSegment): boolean {
    if (status.state === 'stopped') return false;
    if (autoUpdateStopped && segment.autoUpdate) return false;
    if (canApplyPageSegment(segment, displayMode)) return true;
    const alternateMode = displayMode === 'bilingual' ? 'translation-only' : 'bilingual';
    if (segment.display === 'bilingual' && canApplyPageSegment(segment, alternateMode)) {
      if (segment.liveTimer) {
        for (const [id, previous] of deferred) {
          if (previous.liveTimer?.owner === segment.liveTimer.owner) deferred.delete(id);
        }
      }
      deferred.set(segment.id, segment);
    } else {
      skipped++;
    }
    return false;
  }

  function refreshLiveTimer(owner: Element) {
    for (const id of renderer.refreshLiveTimer(owner)) {
      if (bodyResults.delete(id)) bodyApplied = Math.max(0, bodyApplied - 1);
      else navigationApplied = Math.max(0, navigationApplied - 1);
    }
  }

  function setDisplayMode(mode: DisplayMode) {
    if (overview || siteDisplayMode || !checkRoute() || mode === displayMode) return;
    displayMode = mode;

    renderer.restore(bodyResults.keys());
    const entries = [...bodyResults.values()];
    const result = renderer.apply(entries.map(entry => entry.segment), entries.map(entry => entry.result), displayMode);
    bodyApplied = result.applied;
    bodySkipped = result.skipped.filter(item => item.reason !== 'unchanged').length;

    if (!queue || !deferred.size || status.state === 'stopped') return;
    const segments = [...deferred.values()];
    deferred.clear();
    skipped += queue.requeue(segments.filter(canQueue));
  }

  function sendBatch() {
    const connection = port;
    if (!connection || !connectionReady || batchSent || !pending || !queue || status.state === 'stopped') return;
    const batch = { ...pending, items: pending.items.filter(queue.isCurrent) };
    if (!queue.batchStillInZone(batch)) {
      skipped += queue.requeue(batch.items);
      queue.setDispatchEnabled(true);
      pending = undefined;
      waitForContent();
      return;
    }
    const items = batch.items.filter(canQueue);
    if (!items.length) {
      pending = undefined;
      waitForContent();
      queue.setDispatchEnabled(true);
      return;
    }
    pending = { ...batch, items };
    try {
      connection.postMessage({ zone: batch.zone, items: items.map(({ id, text, autoUpdate }) => ({ id, text, autoUpdate: autoUpdate === true })) });
      batchSent = true;
      // 等待响应时保持后台连接
      heartbeat = document.defaultView?.setInterval(() => {
        if (!checkRoute() || port !== connection) return;
        try {
          connection.postMessage('keepalive');
        } catch {
          fail('network');
        }
      }, 20_000);
    } catch {
      fail('network');
    }
  }

  function dispatch(batch: BatchSample) {
    if (!checkRoute() || !queue || status.state === 'stopped') return;
    pending = batch;
    queue.setDispatchEnabled(false);
    status = { ...status, state: 'translating' };
    pill?.show('translating');
    if (port) sendBatch();
    else connect();
  }

  function receive(event: PageSessionEvent) {
    if (!checkRoute() || status.state === 'failed' || stoppedFailure) return;
    if (event.type === 'status-copy') {
      if (!pill) {
        const copy = overview ? {
          ...event.copy, translating: event.copy.overviewTranslating, enabled: event.copy.overviewComplete,
        } : event.copy;
        pill = createStatusPill(document, copy, stopTranslation, event.position, position => {
          void browser.runtime.sendMessage({ type: pagePillPositionMessage, position }).catch(() => undefined);
        });
        pill.show(status.state === 'stopped' ? 'stopped' : overview ? 'translating' : 'identifying');
      }
      return;
    }
    if (status.state === 'stopped' && event.type === 'reading-progress') return;
    if (event.type === 'reading-progress') {
      if (event.accepted && !autoUpdateStopped && !requestedChoice) resumeAutoUpdates();
      return;
    }
    if (event.type === 'auto-update-choice') {
      requestedChoice = undefined;
      if (!event.accepted) {
        if (status.state !== 'stopped') prompt.retry();
        return;
      }
      prompt.clear();
      autoUpdateStopped = event.choice === 'stop';
      if (autoUpdateStopped) blockedAuto.clear();
      else if (status.state !== 'stopped') resumeAutoUpdates();
      return;
    }
    if (event.type === 'ready') {
      autoUpdateCopy = event.autoUpdateCopy;
      if (settingsKey !== undefined && settingsKey !== event.settingsKey) {
        fail('settings-changed');
        return;
      }
      settingsKey = event.settingsKey;
      connectionReady = true;
      readingTracker ??= createReadingActivityTracker(document, at => {
        if (!checkRoute() || status.state === 'stopped' || autoUpdateStopped || requestedChoice) return;
        readingAt = at;
        if (!port) connect();
        else sendReadingProgress();
      });
      sendReadingProgress();
      if (queue) {
        if (status.state === 'stopped') return;
        if (requestedChoice && !sendAutoUpdateChoice()) prompt.retry();
        activateQueue();
        return;
      }
      const scope = detectDomDisplay(document);
      queue = previewViewportQueue(document, scope, () => { checkRoute(); }, {
        ...(overview && !scope.onlySiteParagraphs && { selectText: isOverviewText }),
        ...(overview && {
          onSettled() {
            if (status.state === 'waiting') pill?.show('enabled', true);
          },
        }),
        canQueue,
        dispatch,
        prepareMenuScan: renderer.prepareMenuScan,
        isTranslatedText: renderer.isTranslatedText,
        readOriginalText: renderer.readOriginalText,
        refreshLiveTimer,
        reconcileBilingualEdits(targets) {
          segmentResults.prune();
          for (const id of renderer.reconcileBilingualEdits(targets)) {
            if (bodyResults.delete(id)) bodyApplied = Math.max(0, bodyApplied - 1);
          }
        },
      });
      if (status.state === 'stopped') {
        queue.setDispatchEnabled(false);
        queue.setPaused(true);
      } else activateQueue();
      return;
    }

    clearHeartbeat();
    batchSent = false;
    const batch = pending;
    pending = undefined;
    if (!batch || !queue) {
      if (event.type === 'failed') fail(event.error);
      return;
    }
    if (event.type === 'completed') {
      if (event.result.autoUpdatePaused) {
        const blocked = new Set(event.result.blockedAutoIds);
        for (const segment of batch.items) {
          if (!blocked.has(segment.id) || !queue.isCurrent(segment)) continue;
          blockedAuto.delete(segment.anchor);
          blockedAuto.set(segment.anchor, segment);
        }
        while (blockedAuto.size > 128) blockedAuto.delete(blockedAuto.keys().next().value!);
        if (status.state !== 'stopped') {
          if (autoUpdateCopy) prompt.show(autoUpdateCopy);
          sendReadingProgress();
        }
      }
      const results = new Map(event.result.items.map(item => [item.id, item]));
      const current = batch.items.filter(queue.isCurrent);
      segmentResults.prune();
      const completed = current.flatMap(segment => {
        const result = results.get(segment.id);
        if (!result) return [];
        return segmentResults.collect(segment, result) ?? [];
      });
      const completedResults = new Map(completed.map(({ result }) => [result.id, result]));
      const body = completed.map(entry => entry.segment).filter(segment => segment.display === 'bilingual');
      const navigation = completed.map(entry => entry.segment).filter(segment => segment.display === 'translationOnly');
      for (const segment of body) {
        const result = completedResults.get(segment.id);
        if (result) bodyResults.set(segment.id, { segment, result });
      }
      const bodyResult = renderer.apply(body, body.flatMap(({ id }) => completedResults.get(id) ?? []), displayMode);
      const navigationResult = renderer.apply(navigation, navigation.flatMap(({ id }) => completedResults.get(id) ?? []));
      bodyApplied += bodyResult.applied;
      bodySkipped += bodyResult.skipped.filter(item => item.reason !== 'unchanged').length;
      navigationApplied += navigationResult.applied;
      skipped += event.result.missingIds.length + navigationResult.skipped.filter(item => item.reason !== 'unchanged').length;
    } else {
      skipped += batch.items.length;
    }

    const error = event.type === 'failed' ? event.error : event.result.error;
    if (error && !batchErrors.has(error)) {
      fail(error);
      return;
    }
    batchCompleted = true;
    status = { ...status, error: error ?? status.error };
    if (status.state === 'stopped') return;
    waitForContent();
    queue.setDispatchEnabled(true);
  }

  function connect() {
    if (port) return;
    connectionReady = false;
    try {
      const connection = browser.runtime.connect({ name: sessionPortName });
      port = connection;
      connection.onMessage.addListener((event: PageSessionEvent) => {
        if (port !== connection) return;
        try {
          receive(event);
        } catch {
          fail('unknown');
        }
      });
      connection.onDisconnect.addListener(() => {
        if (port !== connection) return;
        port = undefined;
        connectionReady = false;
        clearHeartbeat();
        if (!checkRoute()) return;
        if (pending || !queue) fail('network');
        else if (requestedChoice) {
          requestedChoice = undefined;
          if (status.state !== 'stopped') prompt.retry();
        }
      });
    } catch {
      fail('network');
    }
  }

  function onOverlapQuery(event: Event) {
    const query = (event as CustomEvent<TranslationOverlapQuery>).detail;
    if (query?.owner !== 'paragraph' || query.overlaps || !Array.isArray(query.sources) || !checkRoute()) return;
    query.overlaps = renderer.hasRenderedOverlap(query.sources);
  }

  document.addEventListener(translationOverlapEvent, onOverlapQuery);
  connect();
  return {
    getStatus(): PageSessionStatus {
      if (!checkRoute()) return { state: 'idle', applied: 0, skipped: 0 };
      return { ...status, displayMode, applied: bodyApplied + navigationApplied, skipped: skipped + bodySkipped + deferred.size };
    },
    setDisplayMode,
    resume,
    checkRoute,
    stop,
  };
}
