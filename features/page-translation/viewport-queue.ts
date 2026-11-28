// 按屏预取
import { findPageHeading, type detectDomDisplay } from './classify';
import { createLiveTimerTracker, readLiveValues } from './live-timer';
import { getPageSegmentBlock, type PageSegmentBlock } from './render-translation';
import { canFitPageSegment, createBatchPlanner, type BatchSample, type BatchZone } from './batch-planner';
import { discoverSegments, extractSegment, isIgnoredSegmentElement, resolveSegmentRange, type SegmentCandidate, type SegmentFilterReason, type SegmentGroup, type TranslationSegment } from './segments';
import { createVisibilityTracker } from './visibility-tracker';

export const prefetchMarginPx = 600;
const sliceMs = 5;
const sampleLimit = 12;
const localNodeLimit = 500;

type Scope = ReturnType<typeof detectDomDisplay>;
type LocalScope = NonNullable<ReturnType<Scope['forRevealed']>>;
type Zone = BatchZone;
type QueueSample = { segment: TranslationSegment; zone: Zone };
export interface QueuePreview {
  queued: number;
  samples: readonly QueueSample[];
  batches: readonly BatchSample[];
}

export type SegmentStatus =
  | { kind: 'queued'; id: string; zone: Zone; block?: PageSegmentBlock }
  | { kind: 'filtered'; reason: SegmentFilterReason }
  | { kind: 'pending' | 'scanning' | 'ambiguous' | 'noSegment' };

export interface QueueControls {
  inspect: (element: Element, point?: { node: Text; offset: number }) => SegmentStatus;
  trialSegments: (batchId: string) => TranslationSegment[] | undefined;
  setPaused: (paused: boolean) => void;
  refreshViewport: () => void;
  setDispatchEnabled: (enabled: boolean) => void;
  batchStillInZone: (batch: BatchSample) => boolean;
  requeue: (segments: readonly TranslationSegment[]) => number;
  noteTextWrite: (node: Text, before: string, after: string) => void;
  isCurrent: (segment: TranslationSegment) => boolean;
  dispose: () => void;
}

interface QueueOptions {
  selectText?: (element: Element, isNavigation: LocalScope['isNavigation']) => boolean;
  onSettled?: () => void;
  canQueue: (segment: TranslationSegment) => boolean;
  dispatch: (batch: BatchSample) => void;
  prepareMenuScan: (root: Element) => void;
  isTranslatedText: (node: Text) => boolean;
  readOriginalText: (node: Text) => string;
  refreshLiveTimer: (owner: Element) => void;
  reconcileBilingualEdits: (targets: ReadonlySet<Node>) => void;
}

const translationUi = '[data-wuji-page-translation], [data-wuji-page-preview], wuji-selection';
const popupSelector = 'dialog, [role="dialog"], [role="alertdialog"], [popover]';
const menuAttributes = ['class', 'style', 'hidden', 'open', 'aria-hidden', 'aria-expanded', 'aria-controls', 'role', 'href'];
const visibilityAttributes = new Set(['class', 'style', 'hidden', 'open', 'aria-hidden']);

export function previewViewportQueue(
  document: Document, scope: Scope, update: (preview: QueuePreview) => void, options?: QueueOptions,
): QueueControls {
  const { body, defaultView } = document;
  if (!body || !defaultView) return { inspect: () => ({ kind: 'noSegment' }), trialSegments: () => undefined, setPaused: () => {}, refreshViewport: () => {}, setDispatchEnabled: () => {}, batchStillInZone: () => false, requeue: () => 0, noteTextWrite: () => {}, isCurrent: () => false, dispose: () => {} };
  const view = defaultView;
  const visibilityTracker = options && createVisibilityTracker(scope.canScanNow, root => {
    scheduleLocalScan(root, 'subtree');
  });
  const discovery = scanSegments(body, scope);
  type LocalJob = { kind: 'menu' | 'subtree'; autoUpdate: boolean };
  const localRoots = new Map<Element, LocalJob>();
  const automaticRoots = new WeakSet<Element>();
  const userMenus = new WeakMap<Element, number>();
  const pendingDisclosures = new Map<Element, number>();
  type OpeningSnapshot = WeakMap<Node, string | null>;
  const openingSnapshots = new Map<Element, OpeningSnapshot>();
  const openingCandidates = new WeakMap<SegmentCandidate, OpeningSnapshot>();
  let lastPointerEntry: { x: number; y: number } | undefined;
  let localScan: { root: Element; segments: ReturnType<typeof discoverSegments>; scope: LocalScope; autoUpdate: boolean; opening?: OpeningSnapshot } | undefined;
  const localScopes = new WeakMap<Range, LocalScope>();
  const pendingObservations = options?.onSettled ? new Set<Element>() : undefined;
  const candidateOrigins = new WeakMap<SegmentCandidate, boolean>();
  const previousStyle = document.createElement('span').style;
  const nodeIds = new WeakMap<Node, number>();
  const seenSegments = new WeakMap<Element, Map<string, string>>();
  const textVersions = new WeakMap<Text, number>();
  const segmentVersions = new WeakMap<TranslationSegment, Map<Text, number>>();
  const ownWrites = new WeakMap<Text, { before: string; after: string }[]>();
  let nextNodeId = 1;
  const candidates = new Map<Element, Set<SegmentCandidate>>();
  const nearby = new Set<Element>();
  const ready = { viewport: new Set<SegmentCandidate>(), prefetch: new Set<SegmentCandidate>() };
  const samples: QueueSample[] = [];
  const batches: BatchSample[] = [];
  const planner = createBatchPlanner(zoneForRange, !!options && !options.selectText, isCurrent, isInteractive);
  type DiagnosticRecord = { status: SegmentStatus; start: SegmentCandidate['start']; end: SegmentCandidate['end'] };
  type IndexedText = { record: DiagnosticRecord; offset: number; start: number; length: number };
  const byText = new WeakMap<Text, IndexedText[]>();
  const byAtom = new WeakMap<Element, { record: DiagnosticRecord; offset: number }[]>();
  const byElement = new WeakMap<Element, DiagnosticRecord | null>();
  const records = new WeakMap<SegmentCandidate, DiagnosticRecord>();
  interface OriginalGroupRecord {
    group: SegmentGroup;
    original: TranslationSegment;
    snapshot: string;
    valid: boolean;
  }
  let originalGroups = new WeakMap<Node, Set<OriginalGroupRecord>>();
  let groupRecords = new WeakMap<SegmentGroup, OriginalGroupRecord>();
  let segmentGroups = new WeakMap<TranslationSegment, OriginalGroupRecord>();
  const discoveredGroups = new Set<SegmentGroup>();
  let scan: Generator<SegmentCandidate> | undefined;
  let rescanNeeded = false;
  let discovered = false;
  let queued = 0;
  let nextSegmentId = 1;
  let frame = 0;
  let batchTimer: number | undefined;
  let batchNeedsUpdate = false;
  let prefetchAllowed = false;
  let navigationAllowed = false;
  let dispatchEnabled = true;
  let stopped = false;
  let paused = false;
  const liveTimers = options && !scope.onlySiteParagraphs ? createLiveTimerTracker(view, owner => {
    collectMenus(owner);
    scheduleLocalScan(owner, 'subtree');
    if (localRoots.size) viewportChanged();
  }, options.refreshLiveTimer, options.readOriginalText) : undefined;

  function schedule() {
    if (!stopped && !paused && !frame) frame = view.requestAnimationFrame(run);
  }

  function rememberHidden(element: Element) {
    if (!visibilityTracker || isIgnoredSegmentElement(element)) return;
    const root = scope.hiddenRootFor(element);
    if (root && root !== body && body.contains(root)) visibilityTracker.rememberHidden(root);
  }

  function trackHidden<T extends { canScan: (element: Element) => boolean }>(scanScope: T): T {
    if (!visibilityTracker) return scanScope;
    return {
      ...scanScope,
      canScan(element: Element) {
        const allowed = scanScope.canScan(element);
        if (!allowed) rememberHidden(element);
        return allowed;
      },
    };
  }

  function scanSegments(root: Element, scanScope: LocalScope) {
    const tracked = trackHidden(scanScope);
    const selectText = options?.selectText;
    if (!selectText) return discoverSegments(root, tracked);

    return discoverSegments(root, {
      ...tracked,
      isBoundary: element => findPageHeading(element) === element || tracked.isBoundary(element),
    }, element => selectText(element, tracked.isNavigation));
  }

  function* nearbyCandidates() {
    for (const anchor of nearby) {
      const group = candidates.get(anchor);
      if (group) yield* group;
    }
  }

  function rescan() {
    if (scan) rescanNeeded = true;
    else scan = nearbyCandidates();
    schedule();
  }

  function viewportChanged() {
    batchNeedsUpdate = true;
    rescan();
  }

  const observer = new IntersectionObserver(entries => {
    for (const entry of entries) {
      pendingObservations?.delete(entry.target);
      if (entry.isIntersecting && candidates.has(entry.target)) nearby.add(entry.target);
      else nearby.delete(entry.target);
    }
    rescan();
  }, { rootMargin: `${prefetchMarginPx}px 0px` });

  function hasUserMenu(element: Element, now = view.performance.now()): boolean {
    for (let parent: Element | null = element; parent && parent !== body; parent = parent.parentElement) {
      if ((userMenus.get(parent) ?? -1) >= now) return true;
    }
    return false;
  }

  function scheduleLocalScan(root: Element, kind: 'menu' | 'subtree' = 'menu', autoUpdate = true) {
    if (kind === 'subtree' && !options?.selectText) root = scope.siteParagraphFor(root) ?? root;
    if (!body.contains(root) || root === body) return;
    autoUpdate &&= !hasUserMenu(root);
    if (autoUpdate) automaticRoots.add(root);
    const existing = localRoots.get(root);
    if (existing) {
      localRoots.set(root, { kind: kind === 'menu' ? kind : existing.kind, autoUpdate: autoUpdate && existing.autoUpdate });
      return;
    }
    for (const [pending, job] of localRoots) {
      if (autoUpdate !== job.autoUpdate) continue;
      if (pending.contains(root) && (kind === 'subtree' || job.kind === 'menu')) return;
      if (root.contains(pending) && (kind === 'menu' || job.kind === 'subtree')) localRoots.delete(pending);
    }
    localRoots.set(root, { kind, autoUpdate });
  }

  function matchesOpening(candidate: SegmentCandidate, snapshot: OpeningSnapshot): boolean {
    return candidate.pieces.every(({ node }) =>
      snapshot.has(node) && snapshot.get(node) === (node instanceof Text ? node.data : null));
  }

  function collectOpenedDisclosures() {
    const now = view.performance.now();
    for (const [trigger, expires] of pendingDisclosures) {
      if (!trigger.isConnected || expires < now) {
        pendingDisclosures.delete(trigger);
        continue;
      }
      const panel = scope.findOpenedDisclosure(trigger);
      if (!panel) continue;
      pendingDisclosures.delete(trigger);
      const snapshot: OpeningSnapshot = new WeakMap();
      const walker = document.createTreeWalker(panel, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
      for (let count = 0, node = walker.nextNode(); node && count < 2000; count++, node = walker.nextNode()) {
        snapshot.set(node, node instanceof Text ? node.data : null);
      }
      openingSnapshots.set(panel, snapshot);
      scheduleLocalScan(panel, 'menu', false);
    }
  }

  function isAutomatic(candidate: SegmentCandidate): boolean {
    const opening = openingCandidates.get(candidate);
    if (opening) return !matchesOpening(candidate, opening);
    for (let parent: Element | null = candidate.anchor; parent && parent !== body; parent = parent.parentElement) {
      const snapshot = openingSnapshots.get(parent);
      if (snapshot && matchesOpening(candidate, snapshot)) return false;
    }
    if (hasUserMenu(candidate.anchor)) return false;
    const origin = candidateOrigins.get(candidate);
    if (origin !== undefined) return origin;
    for (let parent: Element | null = candidate.anchor; parent && parent !== body; parent = parent.parentElement) {
      if (automaticRoots.has(parent)) return true;
    }
    return false;
  }

  function onMenuInteraction(event: MouseEvent) {
    if (event.type === 'pointerover' && (event as PointerEvent).pointerType !== 'mouse') return;
    const { target } = event;
    if (!(target instanceof Element) || target.closest(translationUi)) return;
    const hover = event.type === 'pointerover';
    const moved = lastPointerEntry?.x !== event.clientX || lastPointerEntry.y !== event.clientY;
    const userAction = event.isTrusted && (!hover || moved);
    if (hover && event.isTrusted) lastPointerEntry = { x: event.clientX, y: event.clientY };
    const panels = scope.findMenuFromTrigger(target, hover ? event.relatedTarget : undefined);
    if (!panels.length) {
      if (!hover && userAction) {
        const trigger = scope.findCollapsedDisclosure(target);
        if (trigger) pendingDisclosures.set(trigger, view.performance.now() + 1500);
      }
      return;
    }
    for (const panel of panels) {
      if (userAction) userMenus.set(panel, view.performance.now() + 1500);
      scheduleLocalScan(panel, 'menu', !userAction);
    }
    viewportChanged();
  }

  function collectMenus(node: Node, includeDescendants = false) {
    const element = node instanceof Element ? node : node.parentElement;
    if (element && !element.closest(translationUi)) {
      for (const root of scope.menuRootsFor(element, includeDescendants)) scheduleLocalScan(root);
    }
  }

  function isPageNode(node: Node) {
    const element = node instanceof Element ? node : node.parentElement;
    return (node instanceof Element || node instanceof Text) && !element?.closest(translationUi);
  }

  function noteTextWrite(node: Text, before: string, after: string) {
    if (!mutations || !body.contains(node)) return;
    const writes = ownWrites.get(node);
    const write = { before, after };
    if (writes) writes.push(write);
    else ownWrites.set(node, [write]);
  }

  function scheduleRevealedSubtree(element: Element, oldStyle: string | null): boolean {
    if (!oldStyle || element === body || element.closest(translationUi) || isIgnoredSegmentElement(element)) return false;
    previousStyle.cssText = oldStyle;
    if (previousStyle.display !== 'none'
      || (element instanceof HTMLElement && element.style.display === 'none')) return false;
    scheduleLocalScan(element, 'subtree');
    return true;
  }

  function collectChanges(records: MutationRecord[]) {
    collectOpenedDisclosures();
    const nextValues = new Map<Text, string>();
    const finalValues = new Map<MutationRecord, string>();
    const styleTargets = new Set<Element>();
    const timerTargets = new Set<Node>();
    let removedElements = false;
    // 还原同批写入顺序
    for (const record of [...records].reverse()) {
      if (record.type !== 'characterData' || !(record.target instanceof Text)) continue;
      finalValues.set(record, nextValues.get(record.target) ?? record.target.data);
      nextValues.set(record.target, record.oldValue ?? '');
    }
    for (const record of records) {
      const { target } = record;
      if (!isPageNode(target)) continue;
      if (record.type === 'characterData' && target instanceof Text) {
        const writes = ownWrites.get(target);
        const write = writes?.[0];
        const after = finalValues.get(record);
        if (writes && write?.before === record.oldValue && write.after === after) {
          writes.shift();
          if (!writes.length) ownWrites.delete(target);
          continue;
        }
        if (after !== record.oldValue) {
          textVersions.set(target, (textVersions.get(target) ?? 0) + 1);
          timerTargets.add(target);
          if (!liveTimers?.ownsMutation(target)) {
            collectMenus(target);
            const parent = target.parentElement;
            if (parent && !options?.selectText && scope.siteParagraphFor(parent)) {
              scheduleLocalScan(parent, 'subtree');
            } else if (parent && options?.selectText?.(parent, scope.isNavigation)) {
              scheduleLocalScan(findPageHeading(parent) ?? parent, 'subtree');
            }
          }
        }
      } else if (record.type === 'attributes') {
        timerTargets.add(target);
        if (record.attributeName === 'href' && target instanceof Element
          && !options?.selectText && scope.siteParagraphFor(target)) {
          scheduleLocalScan(target, 'subtree');
        }
        if (target instanceof Element && visibilityAttributes.has(record.attributeName ?? '')
          && visibilityTracker?.markChanged(target)) schedule();
        if (record.attributeName === 'style' && target instanceof Element) {
          if (styleTargets.has(target)) continue;
          styleTargets.add(target);
          if (scheduleRevealedSubtree(target, record.oldValue)) continue;
        }
        collectMenus(target, record.attributeName !== 'href');
      } else if (record.type === 'childList') {
        const added = [...record.addedNodes].filter(isPageNode);
        const removed = [...record.removedNodes].filter(isPageNode);
        if (added.length || removed.length) timerTargets.add(target);
        if (liveTimers?.ownsMutation(target)) continue;
        removedElements ||= removed.some(node => node instanceof Element);
        if (added.length || removed.length) collectMenus(target);
        if (removed.length && target instanceof Element && !options?.selectText && scope.siteParagraphFor(target)) {
          scheduleLocalScan(target, 'subtree');
        }
        for (const node of added) {
          collectMenus(node, true);
          if (node instanceof Text && !node.data.trim()) continue;
          const root = node instanceof Element ? node : node.parentElement;
          if (root && !isIgnoredSegmentElement(root)) {
            scheduleLocalScan((options?.selectText && findPageHeading(root)) || root, 'subtree');
          }
        }
      }
    }
    if (removedElements) {
      for (const [target, group] of candidates) {
        if (target.isConnected) continue;
        for (const candidate of group) remove(candidate);
      }
    }
    options?.reconcileBilingualEdits(timerTargets);
    liveTimers?.onChanges(timerTargets, removedElements);
    if (localRoots.size || removedElements) viewportChanged();
  }

  const mutations = options && new MutationObserver(collectChanges);
  mutations?.observe(body, {
    subtree: true, childList: true, characterData: true, characterDataOldValue: true,
    attributes: true, attributeOldValue: true, attributeFilter: menuAttributes,
  });

  function indexElement(element: Element, record: DiagnosticRecord) {
    const previous = byElement.get(element);
    if (previous !== record) byElement.set(element, previous === undefined ? record : null);
  }

  function inspect(element: Element, point?: { node: Text; offset: number }): SegmentStatus {
    if (point) {
      const entries = byText.get(point.node) ?? [];
      const matches = entries.filter(entry => point.offset >= entry.start && point.offset < entry.start + entry.length);
      let pending = false;
      for (const { record, offset, start } of matches) {
        const position = offset + point.offset - start;
        const from = record.start.resolved ?? record.start.at;
        const to = record.end.resolved ?? record.end.at;
        if (from <= position && position < to && record.status.kind !== 'pending') return record.status;
        pending ||= record.status.kind === 'pending';
      }
      if (pending) return { kind: 'pending' };
      // 行内代码按元素索引
      for (let parent = point.node.parentElement; parent && element.contains(parent); parent = parent.parentElement) {
        const entries = byAtom.get(parent);
        if (!entries) continue;
        for (const { record, offset } of entries) {
          if (record.status.kind !== 'pending'
            && (record.start.resolved ?? record.start.at) <= offset
            && offset < (record.end.resolved ?? record.end.at)) return record.status;
        }
        if (entries.some(({ record }) => record.status.kind === 'pending')) return { kind: 'pending' };
      }
      return { kind: discovered ? 'noSegment' : 'scanning' };
    }
    const record = byElement.get(element);
    if (record === null) return { kind: 'ambiguous' };
    if (record && (discovered || record.status.kind === 'queued')) return record.status;
    return { kind: discovered ? 'noSegment' : 'scanning' };
  }

  function discover(candidate: SegmentCandidate) {
    const { target } = candidate;
    if (!target.isConnected) return;
    if (candidate.group) discoveredGroups.add(candidate.group);
    let group = candidates.get(target);
    if (!group) {
      group = new Set();
      candidates.set(target, group);
      pendingObservations?.add(target);
      observer.observe(target);
    }
    group.add(candidate);
    const record: DiagnosticRecord = { status: { kind: 'pending' }, start: candidate.start, end: candidate.end };
    records.set(candidate, record);
    indexElement(candidate.anchor, record);
    for (const { node, offset, start, length } of candidate.pieces) {
      if (node instanceof Text) {
        const entries = byText.get(node);
        const entry = { record, offset, start, length };
        if (entries) entries.push(entry);
        else byText.set(node, [entry]);
      } else {
        const entries = byAtom.get(node);
        if (entries) entries.push({ record, offset });
        else byAtom.set(node, [{ record, offset }]);
        indexElement(node, record);
      }
      if (node.parentElement) indexElement(node.parentElement, record);
    }
    if (nearby.has(target)) rescan();
  }

  function measure(candidate: SegmentCandidate): Zone | undefined {
    if (!nearby.has(candidate.target) || !candidate.anchor.isConnected) return;
    return zoneForRange(candidate.range);
  }

  function zoneForRange(range: Range): Zone | undefined {
    const localScope = localScopes.get(range);
    if (localScope) {
      const node = range.commonAncestorContainer;
      const element = node instanceof Element ? node : node.parentElement;
      if (!element?.isConnected || !localScope.canScan(element)) return;
    }
    const { top, bottom, left, right, width, height } = range.getBoundingClientRect();
    if (width <= 0 || height <= 0 || right <= 0 || left >= view.innerWidth) return;
    if (bottom > 0 && top < view.innerHeight) return 'viewport';
    if (bottom > -prefetchMarginPx && top < view.innerHeight + prefetchMarginPx) return 'prefetch';
  }

  function remove(candidate: SegmentCandidate) {
    ready.viewport.delete(candidate);
    ready.prefetch.delete(candidate);
    const { target } = candidate;
    const group = candidates.get(target);
    group?.delete(candidate);
    if (!group?.size) {
      candidates.delete(target);
      pendingObservations?.delete(target);
      nearby.delete(target);
      observer.unobserve(target);
    }
  }

  function localDiscoveryStep() {
    if (!localScan) {
      let job = localRoots.entries().next().value;
      for (const root of openingSnapshots.keys()) {
        const pending = localRoots.get(root);
        if (pending) {
          job = [root, pending];
          break;
        }
      }
      if (!job) return;
      const [root, { kind, autoUpdate }] = job;
      localRoots.delete(root);
      if (!body.contains(root)) {
        openingSnapshots.delete(root);
        return;
      }
      if (kind === 'subtree') {
        if (visibilityTracker ? !scope.canScanNow(root) : scope.isExcluded(root)) {
          rememberHidden(root);
          return;
        }
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
          acceptNode: node => node instanceof Element && scope.isExcluded(node)
            ? NodeFilter.FILTER_REJECT
            : NodeFilter.FILTER_ACCEPT,
        });
        for (let count = 1; walker.nextNode(); count++) {
          if (count >= localNodeLimit) {
            collectMenus(root, true);
            return;
          }
        }
      }
      const localScope = kind === 'menu' ? scope.forMenu(root) : scope.forRevealed(root);
      if (!localScope?.canScan(root)) {
        rememberHidden(root);
        openingSnapshots.delete(root);
        return;
      }
      options?.prepareMenuScan(root);
      localScan = { root, segments: scanSegments(root, localScope), scope: localScope, autoUpdate,
        opening: openingSnapshots.get(root) };
    }
    if (!body.contains(localScan.root)) {
      localScan.segments.return(undefined);
      if (openingSnapshots.get(localScan.root) === localScan.opening) openingSnapshots.delete(localScan.root);
      localScan = undefined;
      return;
    }
    const step = localScan.segments.next();
    if (step.done) {
      if (openingSnapshots.get(localScan.root) === localScan.opening) openingSnapshots.delete(localScan.root);
      localScan = undefined;
    } else if (step.value) {
      localScopes.set(step.value.range, localScan.scope);
      const { opening } = localScan;
      if (opening) openingCandidates.set(step.value, opening);
      candidateOrigins.set(step.value, localScan.autoUpdate);
      discover(step.value);
    }
  }

  function nodeId(node: Node): number {
    const id = nodeIds.get(node);
    if (id !== undefined) return id;
    nodeIds.set(node, nextNodeId);
    return nextNodeId++;
  }

  function rememberSegment(segment: TranslationSegment): boolean {
    if (!options) return true;
    if (segment.sources.some(({ node }) => node instanceof Text && options.isTranslatedText(node))) return false;
    const versions = new Map<Text, number>();
    for (const { node } of segment.sources) {
      if (node instanceof Text) versions.set(node, textVersions.get(node) ?? 0);
    }
    const positions = segmentPositions(segment);
    const content = JSON.stringify([segment.fragment?.group.complete?.text, segment.text, [...versions.values()],
      [...segment.inline.values()].map(({ element, href }) => [nodeId(element), href])]);
    let seen = seenSegments.get(segment.anchor);
    if (seen?.get(positions) === content) return false;
    if (!seen) {
      seen = new Map();
      seenSegments.set(segment.anchor, seen);
    }
    seen.set(positions, content);
    segmentVersions.set(segment, versions);
    return true;
  }

  function segmentPositions(segment: TranslationSegment): string {
    return JSON.stringify(segment.sources.map(({ node, start }) => [nodeId(node), start]));
  }

  function isCurrent(segment: TranslationSegment) {
    const originalGroup = segmentGroups.get(segment);
    if (originalGroup && (!originalGroup.valid || !originalStillMatches(originalGroup))) return false;
    if (scope.onlySiteParagraphs && (!scope.canScanNow(segment.root)
      || (scope.siteParagraphFor(segment.root) !== segment.root && !scope.isSiteNavigation(segment.root)))) return false;
    const selectText = options?.selectText;
    if (selectText) {
      const { isNavigation } = localScopes.get(segment.range) ?? scope;
      if (segment.sources.some(({ node }) => {
        const element = node instanceof Element ? node : node.parentElement;
        return !element || !scope.canScanNow(element) || !selectText(element, isNavigation);
      })) return false;
    }
    if (segment.liveTimer) return readLiveValues(segment.liveTimer) !== undefined;
    if (liveTimers?.isSuppressed(segment)) return false;
    if (!segment.anchor.isConnected || !segment.root.isConnected
      || segment.sources.some(({ node, parent }) => !node.isConnected || node.parentElement !== parent)) return false;
    const versions = segmentVersions.get(segment);
    return !versions || [...versions].every(([node, version]) => (textVersions.get(node) ?? 0) === version);
  }

  function isInteractive(segment: TranslationSegment) {
    const localScope = localScopes.get(segment.range);
    return !!localScope && (localScope.isNavigation(segment.anchor) || !!segment.anchor.closest(popupSelector));
  }

  function groupSnapshot(segment: TranslationSegment): string {
    return JSON.stringify([
      segment.display, segment.text,
      segment.sources.map(({ node, parent, start, value }) => [
        nodeId(node), parent && nodeId(parent), start, value,
        node instanceof Text ? textVersions.get(node) ?? 0 : null,
      ]),
      [...segment.inline.values()].map(({ element, parent, href }) => [nodeId(element), parent && nodeId(parent), href]),
    ]);
  }

  function originalStillMatches(record: OriginalGroupRecord): boolean {
    const { original } = record;
    return original.anchor.isConnected && original.anchor.parentElement === original.anchorParent
      && original.sources.every(({ node, parent, start, value, whole }) => node.isConnected
        && node.parentElement === parent && original.anchor.contains(node)
        && (node instanceof Text ? (whole ? node.data : node.data.slice(start, start + value.length)) === value
          : node.textContent === value))
      && [...original.inline.values()].every(({ element, parent, href }) => element.isConnected
        && element.parentElement === parent && element.getAttribute('href') === href)
      && groupSnapshot(original) === record.snapshot;
  }

  function invalidateGroup(record: OriginalGroupRecord) {
    record.valid = false;
    for (const segment of [record.original, ...(record.group.originals ?? [])]) {
      seenSegments.get(segment.anchor)?.delete(segmentPositions(segment));
    }
    for (const part of record.group.candidates) {
      remove(part);
      const diagnostic = records.get(part);
      if (diagnostic) diagnostic.status = { kind: 'filtered', reason: 'contentChanged' };
    }
    for (const { node } of record.original.sources) originalGroups.get(node)?.delete(record);
  }

  function reconcileGroups() {
    for (const group of discoveredGroups) {
      if (!group.sealed) continue;
      discoveredGroups.delete(group);
      if (groupRecords.has(group)) continue;
      const first = group.candidates[0];
      if (!first || !resolveSegmentRange(first)) continue;
      const extracted = group.complete ? { segment: group.complete }
        : extractSegment(first, '', localScopes.get(first.range) ?? scope);
      if (!('segment' in extracted)) continue;
      const original = extracted.segment;
      const snapshot = groupSnapshot(original);
      const previous = new Set(original.sources.flatMap(({ node }) => [...(originalGroups.get(node) ?? [])]));
      let duplicate: OriginalGroupRecord | undefined;
      for (const record of previous) {
        if (record.valid && record.snapshot === snapshot && originalStillMatches(record)) {
          duplicate = record;
          continue;
        }
        // 同节点的独立段不互相替换
        const overlaps = original.sources.some(source => record.original.sources.some(old => old.node === source.node
          && (source.node instanceof Element || (source.start < old.start + old.value.length
            && old.start < source.start + source.value.length))));
        if (!originalStillMatches(record) || overlaps) invalidateGroup(record);
      }
      if (duplicate) {
        groupRecords.set(group, duplicate);
        for (const [index, part] of group.candidates.entries()) {
          remove(part);
          const diagnostic = records.get(part);
          const oldPart = duplicate.group.candidates[index];
          const retained = oldPart && records.get(oldPart);
          if (diagnostic && retained) Object.defineProperty(diagnostic, 'status', {
            get: () => retained.status,
            set: (status: SegmentStatus) => { retained.status = status; },
          });
        }
        rescan();
        continue;
      }
      if (original.display !== 'bilingual' || group.candidates.length < 2) continue;
      const record: OriginalGroupRecord = { group, original, snapshot, valid: true };
      groupRecords.set(group, record);
      for (const { node } of original.sources) {
        let indexed = originalGroups.get(node);
        if (!indexed) originalGroups.set(node, indexed = new Set());
        indexed.add(record);
      }
    }
  }

  function wholeSegment(candidate: SegmentCandidate, id: string, zone: Zone): TranslationSegment | undefined {
    const group = candidate.group;
    const complete = group?.complete;
    if (!group?.sealed || !complete || complete.display !== 'bilingual') return;
    const segment = { ...complete, id };
    if (!canFitPageSegment(segment) || !isCurrent(segment)
      || getPageSegmentBlock(segment)?.reason === 'stale') return;
    const localScope = localScopes.get(candidate.range);
    const automatic = options ? isAutomatic(candidate) : false;
    for (const part of group.candidates) {
      if (records.get(part)?.status.kind !== 'pending'
        || !candidates.get(part.target)?.has(part)
        || localScopes.get(part.range) !== localScope
        || !resolveSegmentRange(part) || measure(part) !== zone
        || (options && isAutomatic(part) !== automatic)) return;
    }
    return segment;
  }

  function run() {
    frame = 0;
    visibilityTracker?.flush();
    const deadline = view.performance.now() + sliceMs;

    while ((localScan || localRoots.size) && view.performance.now() < deadline - 4) localDiscoveryStep();

    while (!discovered && view.performance.now() < deadline - 2) {
      const step = discovery.next();
      discovered = !!step.done;
      if (step.value) discover(step.value);
    }

    while ((localScan || localRoots.size) && view.performance.now() < deadline - 2) localDiscoveryStep();

    reconcileGroups();

    while (scan && view.performance.now() < deadline - 1) {
      const step = scan.next();
      if (step.done) {
        scan = rescanNeeded ? nearbyCandidates() : undefined;
        rescanNeeded = false;
        ready.viewport = new Set([...ready.viewport].sort((a, b) => a.order - b.order));
        ready.prefetch = new Set([...ready.prefetch].sort((a, b) => a.order - b.order));
        break;
      }
      const candidate = step.value;
      if (!candidates.get(candidate.target)?.has(candidate)) continue;
      ready.viewport.delete(candidate);
      ready.prefetch.delete(candidate);
      const zone = measure(candidate);
      if (zone) ready[zone].add(candidate);
    }

    while (view.performance.now() < deadline) {
      const candidate = ready.viewport.values().next().value
        ?? (!scan ? ready.prefetch.values().next().value : undefined);
      if (!candidate) break;
      if (!candidates.get(candidate.target)?.has(candidate)) {
        ready.viewport.delete(candidate);
        ready.prefetch.delete(candidate);
        continue;
      }
      if (candidate.group && !candidate.group.sealed) break;
      ready.viewport.delete(candidate);
      ready.prefetch.delete(candidate);
      let zone = measure(candidate);
      if (!zone) continue;
      const record = records.get(candidate)!;
      if (!candidate.resolved) {
        if (!resolveSegmentRange(candidate)) {
          remove(candidate);
          record.status = { kind: 'filtered', reason: 'contentChanged' };
          continue;
        }
        zone = measure(candidate);
        if (!zone) continue;
      }
      if (zone === 'prefetch' && scan) {
        ready.prefetch.add(candidate);
        continue;
      }
      const localScope = localScopes.get(candidate.range);
      const id = `p${nextSegmentId}`;
      const whole = wholeSegment(candidate, id, zone);
      const selected = whole ? candidate.group!.candidates : [candidate];
      for (const part of selected) remove(part);
      const result = whole ? { segment: whole } : extractSegment(candidate, id, localScope ?? scope);
      if ('reason' in result) {
        record.status = { kind: 'filtered', reason: result.reason };
        continue;
      }
      nextSegmentId++;
      const now = view.performance.now();
      const segment = liveTimers ? liveTimers.prepare(result.segment, now) : result.segment;
      if (!segment) continue;
      const originalGroup = candidate.group && groupRecords.get(candidate.group);
      if (originalGroup) segmentGroups.set(segment, originalGroup);
      if (localScope && segment.range !== candidate.range) localScopes.set(segment.range, localScope);
      if (options && isAutomatic(candidate)) segment.autoUpdate = true;
      if (options && !options.canQueue(segment)) continue;
      if (!rememberSegment(segment)) continue;
      if (!planner.add(segment, now)) {
        for (const part of selected) records.get(part)!.status = { kind: 'filtered', reason: 'overBudget' };
        continue;
      }
      liveTimers?.markHandled(segment);
      const status: SegmentStatus = { kind: 'queued', id: segment.id, zone };
      if (!options) status.block = getPageSegmentBlock(segment);
      for (const part of selected) records.get(part)!.status = status;
      batchNeedsUpdate = true;
      queued++;
      samples.push({ segment, zone });
      if (samples.length > sampleLimit) samples.shift();
    }

    const allowPrefetch = !scan && !ready.viewport.size && (!options || discovered);
    const allowNavigation = !options || allowPrefetch;
    if (dispatchEnabled && (batchNeedsUpdate || (allowPrefetch && !prefetchAllowed)
      || (allowNavigation && !navigationAllowed))) {
      batchNeedsUpdate = false;
      if (batchTimer !== undefined) view.clearTimeout(batchTimer);
      batchTimer = undefined;
      const now = view.performance.now();
      const { batch, nextAt } = planner.next(now, allowPrefetch, allowNavigation);
      if (batch) {
        if (options) options.dispatch(batch);
        else {
          batches.push(batch);
          if (batches.length > sampleLimit) batches.shift();
        }
      }
      if (dispatchEnabled && !stopped && nextAt !== undefined) {
        batchTimer = view.setTimeout(() => {
          batchNeedsUpdate = true;
          schedule();
        }, Math.max(0, nextAt - now));
      }
    }
    prefetchAllowed = allowPrefetch;
    navigationAllowed = allowNavigation;
    update({ queued, samples, batches });
    if (!discovered || localScan || localRoots.size || scan || ready.viewport.size || ready.prefetch.size) schedule();
    else if (dispatchEnabled && batchTimer === undefined && !pendingObservations?.size) options?.onSettled?.();
  }

  view.addEventListener('scroll', viewportChanged, { capture: true, passive: true });
  view.addEventListener('resize', viewportChanged);
  if (options) {
    document.addEventListener('click', onMenuInteraction, true);
    document.addEventListener('pointerover', onMenuInteraction, true);
  }
  schedule();
  function dispose() {
    stopped = true;
    if (frame) view.cancelAnimationFrame(frame);
    if (batchTimer !== undefined) view.clearTimeout(batchTimer);
    planner.clear();
    observer.disconnect();
    mutations?.disconnect();
    visibilityTracker?.clear();
    liveTimers?.dispose();
    localScan?.segments.return(undefined);
    localRoots.clear();
    pendingDisclosures.clear();
    openingSnapshots.clear();
    discovery.return(undefined);
    view.removeEventListener('scroll', viewportChanged, true);
    view.removeEventListener('resize', viewportChanged);
    if (options) {
      document.removeEventListener('click', onMenuInteraction, true);
      document.removeEventListener('pointerover', onMenuInteraction, true);
    }
    candidates.clear();
    discoveredGroups.clear();
    originalGroups = new WeakMap();
    groupRecords = new WeakMap();
    segmentGroups = new WeakMap();
    pendingObservations?.clear();
    nearby.clear();
    scan = undefined;
    samples.length = 0;
    batches.length = 0;
    ready.viewport.clear();
    ready.prefetch.clear();
  }
  function trialSegments(batchId: string): TranslationSegment[] | undefined {
    const batch = batches.find(item => item.id === batchId && item.zone === 'viewport');
    if (stopped || !batch || batch.items.some(({ range }) =>
      !range.commonAncestorContainer.isConnected || zoneForRange(range) !== 'viewport')) return;
    return batch.items;
  }

  function setPaused(value: boolean) {
    paused = value;
    if (!paused) {
      viewportChanged();
      return;
    }
    if (frame) view.cancelAnimationFrame(frame);
    frame = 0;
    if (batchTimer !== undefined) view.clearTimeout(batchTimer);
    batchTimer = undefined;
  }

  function setDispatchEnabled(enabled: boolean) {
    dispatchEnabled = enabled;
    if (enabled) {
      batchNeedsUpdate = true;
      schedule();
    } else if (batchTimer !== undefined) {
      view.clearTimeout(batchTimer);
      batchTimer = undefined;
    }
  }

  return {
    inspect, trialSegments, setPaused, refreshViewport: viewportChanged, setDispatchEnabled, dispose, noteTextWrite, isCurrent,
    batchStillInZone: batch => batch.items.every(segment =>
      segment.range.commonAncestorContainer.isConnected && zoneForRange(segment.range) === batch.zone),
    requeue: segments => {
      const now = view.performance.now();
      let rejected = 0;
      for (const segment of segments) {
        if (!isCurrent(segment)) continue;
        if (planner.add(segment, now)) liveTimers?.markHandled(segment);
        else rejected++;
      }
      batchNeedsUpdate = true;
      schedule();
      return rejected;
    },
  };
}
