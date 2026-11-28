import { createSegmentResults } from './segment-results';
// 展示最终分类
import type { detectDomDisplay, DomDisplayInspection, ScopeKind } from './classify';
import type { PageBatchError, PageBatchEvent, PageBatchItem, PageBatchTranslation } from '@/shared/page-batch';
import type { BatchSample, BatchTrigger } from './batch-planner';
import { isIgnoredSegmentElement, type SegmentFilterReason, type TranslationSegment } from './segments';
import { createPageTranslationRenderer, getPageSegmentBlock, type ApplySkipReason, type PageSegmentBlock } from './render-translation';
import type { QueueControls, QueuePreview, SegmentStatus } from './viewport-queue';

export interface PreviewCopy {
  debug: Record<'detection' | 'detail' | 'locate' | 'locateContainer' | 'reason' | 'element' | 'impact' | 'stale' | 'technical' | 'depth' | 'nodes' | 'wrapper' | 'break' | 'ancestor' | 'fallback' | 'position' | 'parent' | 'link' | 'button' | 'editable' | 'table' | 'disclosure' | 'unavailable' | 'guide' | 'belongs' | 'batchLabel' | 'idHint' | 'sourceElement' | 'matchedElement' | 'displayMode' | 'layoutHint' | 'modelTitle' | 'modelHint' | 'structureTitle' | 'linkReason' | 'buttonReason' | 'editableReason' | 'tableReason' | 'disclosureReason' | 'exitInspect', string>;
  title: string;
  close: string;
  navigation: string;
  excluded: string;
  domMode: string;
  domDefault: string;
  domTranslationOnly: string;
  domNoText: string;
  inspect: string;
  inspectHint: string;
  queued: string;
  viewport: string;
  prefetch: string;
  batchPreview: string;
  batchSegments: string;
  batchTokens: string;
  batchPending: string;
  batchTriggers: Record<BatchTrigger, string>;
  batchTrial: {
    action: string;
    running: string;
    moved: string;
    summary: string;
    missing: string;
    usage: string;
    usageUnavailable: string;
    original: string;
    translation: string;
    errors: Record<PageBatchError, string>;
  };
  rendering: {
    apply: string;
    restore: string;
    applied: string;
    pendingFragments: string;
    restored: string;
    restorePreserved: string;
    skipped: Record<ApplySkipReason, string>;
  };
  eligibility: {
    passed: string;
    blocked: string;
    reasons: Record<PageSegmentBlock['reason'], string>;
  };
  segmentStatus: Record<SegmentStatus['kind'] | 'ignored', string>;
  segmentFilterReasons: Record<SegmentFilterReason, string>;
  reasons: Record<Extract<DomDisplayInspection, { kind: 'excluded' }>['reason'], string>;
}

interface ScopePreview {
  dom: ReturnType<typeof detectDomDisplay>;
  domMs: number;
  startQueue: (update: (preview: QueuePreview) => void) => QueueControls;
  trialBatch: (items: PageBatchItem[], signal: AbortSignal) => Promise<PageBatchEvent>;
  copy: PreviewCopy;
}

const frameLimit = 60;

type BatchSummary = BatchSample & { segmentIds: string[] };
const previewBatchLimit = 36;
// 保留旧统计入口
const showLegacyQueue = false;

const colors: Record<ScopeKind, string> = {
  navigation: '#356bce',
  excluded: '#bd3c47',
};

export function renderScopePreview(document: Document, preview: ScopePreview): () => void {
  const view = document.defaultView!;
  const { copy, dom } = preview;
  const host = document.createElement('div');
  host.setAttribute('data-wuji-page-preview', '');
  host.style.cssText = 'all:initial!important;position:fixed!important;inset:0!important;z-index:2147483647!important;pointer-events:none!important';
  const shadow = host.attachShadow({ mode: 'closed' });

  const style = document.createElement('style');
  style.textContent = `
    :host { color-scheme: light; }
    section { position: absolute; right: 12px; bottom: 12px; width: 440px; max-width: calc(100vw - 48px); max-height: 65vh; overflow: auto;
      padding: 10px 12px; border: 1px solid #ddd; border-radius: 8px; color: #202124;
      background: #fff; box-shadow: 0 2px 12px #0003; font: 13px/1.5 system-ui; pointer-events: auto; }
    header { display: flex; justify-content: space-between; gap: 12px; }
    *, *::before, *::after { box-sizing: border-box; }
    button { cursor: pointer; font: inherit; border: 1px solid #d9dade; border-radius: 5px; padding: 4px 8px; color: inherit; background: #fff; }
    button:hover:not(:disabled) { background: #f7f7f5; }
    button:focus-visible, summary:focus-visible { outline: 2px solid #356bce; outline-offset: 2px; }
    button:disabled { cursor: default; opacity: .5; }
    summary { cursor: pointer; }
    .batch { border-bottom: 1px solid #e3e4e7; padding: 6px 0; }
    .segment-choice { display: block; width: 100%; text-align: left; margin-top: 4px; overflow-wrap: anywhere; }
    .segment-choice[aria-pressed='true'] { background: #fff4cc; outline: none; border-color: #c5a647; }
    .segment-detail { border: 1px solid #e3e4e7; border-radius: 6px; margin-top: 8px; padding: 10px; overflow-wrap: anywhere; }
    .segment-detail .segment-text { max-height: 16vh; overflow: auto; }
    .diagnosis { background: #fff4cc; padding: 8px; border-radius: 4px; margin-top: 8px; white-space: pre-line; }
    .technical { color: #62666d; white-space: pre-wrap; }
    .batch-list { list-style: none; padding: 0; margin: 6px 0; }
    @media (max-width: 520px) { section { right: 8px; bottom: 8px; max-width: calc(100vw - 16px); } }
    .controls { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-top: 6px; }
    p { margin: 4px 0 0; }
    .segments { margin: 4px 0 0; padding: 0; list-style: none; max-height: 24vh; overflow: auto; }
    .segments li { padding-block: 3px; overflow-wrap: anywhere; }
    .segments mark { color: inherit; background: #fff4cc; font-weight: 700; }
    .segment-text { white-space: pre-wrap; }
    .batch-trial { margin-block: 6px; overflow-wrap: anywhere; }
    button[aria-pressed='true'] { outline: 2px solid #356bce; }
    section { display: flex; flex-direction: column; overflow: hidden; padding: 0; background: #f7f7f5; }
    header { align-items: center; padding: 12px 14px; background: #fff; border-bottom: 1px solid #e3e4e7; flex-shrink: 0; }
    header strong { font-size: 15px; }
    header button { border: 0; color: #62666d; }
    section > .controls { padding: 10px 14px 0; margin: 0; flex-shrink: 0; justify-content: space-between; }
    section > .controls > button { background: #202124; color: #fff; border-color: #202124; font-weight: 600; padding: 7px 12px; }
    section > .controls > button:hover { background: #383a3d; }
    section > .controls > button[aria-pressed='true'] { background: #fff4cc; color: #202124; border-color: #c5a647; outline: none; }
    section > .controls details { color: #62666d; font-size: 12px; }
    .guide { margin: 6px 14px 10px; color: #62666d; font-size: 12px; flex-shrink: 0; }
    .panel-body { overflow: auto; min-height: 0; padding: 0 14px 14px; }
    .panel-body > details > summary { font-weight: 600; padding: 12px 0 6px; }
    .segment-detail { background: #fff; margin: 0; padding: 12px; }
    .detail-header { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
    .detail-heading { font-size: 12px; color: #62666d; font-weight: 500; }
    .detail-header .controls { margin: 0; }
    .detail-header button, .matched-row button { font-size: 12px; white-space: nowrap; border: 0; color: #62666d; padding: 3px 4px; }
    .segment-detail > .segment-text { font-size: 15px; font-weight: 600; margin-top: 8px; max-height: 10vh; }
    .diagnosis { margin-top: 12px; padding: 10px; font-size: 12px; }
    .diagnosis strong { display: block; font-size: 13px; }
    .diagnosis p { color: #62604d; margin-top: 5px; }
    .matched-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-top: 6px; font-size: 12px; color: #62666d; }
    .matched-row p { overflow-wrap: anywhere; min-width: 0; }
    .segment-detail > details { margin-top: 8px; font-size: 12px; color: #62666d; }
    .batch { background: #fff; border: 1px solid #e3e4e7; border-radius: 6px; margin-top: 8px; padding: 0; overflow: hidden; }
    .batch > summary { background: #ededeb; padding: 9px 10px; font-size: 12px; font-weight: 600; }
    .batch > .technical { font-size: 11px; padding: 3px 10px; }
    .segment-choice { display: flex; gap: 10px; align-items: baseline; margin: 0; border: 0; border-top: 1px solid #f0f0ee; border-left: 3px solid transparent; border-radius: 0; padding: 8px; }
    .segment-number { color: #787c82; font-size: 11px; min-width: 28px; flex-shrink: 0; }
    .segment-excerpt { overflow: hidden; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; font-size: 13px; }
    .segment-choice[aria-pressed='true'] { border-color: #f0f0ee; border-left-color: #b1902c; font-weight: 600; }
    .batch-actions { padding: 10px; border-top: 1px solid #e3e4e7; text-align: right; }
    .batch-actions button { background: #202124; color: #fff; font-weight: 600; }
    .batch-actions button:hover:not(:disabled) { background: #383a3d; }
    .technical-fields { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 5px 10px; margin: 8px 0; }
    .technical-fields dt { color: #787c82; }
    .technical-fields dd { margin: 0; overflow-wrap: anywhere; color: #202124; }
    pre.technical { font: 12px/1.6 ui-monospace, monospace; padding: 8px; background: #f7f7f5; border-radius: 4px; overflow-wrap: anywhere; }
    .model-input { max-height: 20vh; overflow: auto; }
    .region { position: absolute; box-sizing: border-box; border: 2px solid var(--color); }
    .inspection-frame { border: 2px solid #fbbf24; }
    .label { position: absolute; top: 0; left: 0; max-width: 100%; overflow: hidden;
      white-space: nowrap; padding: 0 4px; color: #fff; background: var(--color); font: 11px/1.5 system-ui; }
  `;
  const layer = document.createElement('div');
  layer.setAttribute('aria-hidden', 'true');
  const panel = document.createElement('section');
  const header = document.createElement('header');
  const title = document.createElement('strong');
  title.textContent = copy.title;
  const close = document.createElement('button');
  close.type = 'button';
  close.textContent = copy.close;
  header.append(title, close);
  panel.append(header);
  const body = document.createElement('div');
  body.className = 'panel-body';

  const byElement = new Map(dom.regions.map(region => [region.element, region]));

  const controls = document.createElement('div');
  controls.className = 'controls';
  const inspect = document.createElement('button');
  inspect.type = 'button';
  inspect.textContent = copy.inspect;
  inspect.setAttribute('aria-pressed', 'false');
  controls.append(inspect);
  const guide = document.createElement('p');
  guide.className = 'guide';
  guide.textContent = copy.debug.guide;
  const summary = document.createElement('p');
  summary.setAttribute('role', 'status');
  const diagnostic = document.createElement('p');
  diagnostic.setAttribute('role', 'status');
  diagnostic.hidden = true;
  const detection = document.createElement('details');
  const detectionTitle = document.createElement('summary');
  detectionTitle.textContent = copy.debug.detection;
  detection.append(detectionTitle, summary);
  controls.append(detection);
  const segmentDetail = document.createElement('div');
  segmentDetail.className = 'segment-detail';
  segmentDetail.hidden = true;
  const queueSummary = document.createElement('p');
  const segments = document.createElement('ul');
  segments.className = 'segments';
  const batchDetails = document.createElement('details');
  batchDetails.open = true;
  const batchSummary = document.createElement('summary');
  batchSummary.textContent = copy.batchPreview;
  const batchList = document.createElement('ul');
  batchList.className = 'batch-list';
  const trialStatus = document.createElement('p');
  trialStatus.setAttribute('role', 'status');
  trialStatus.className = 'batch-trial';
  const trialList = document.createElement('ul');
  trialList.className = 'segments';
  const renderingActions = document.createElement('div');
  renderingActions.className = 'controls';
  const apply = document.createElement('button');
  apply.type = 'button';
  apply.textContent = copy.rendering.apply;
  apply.disabled = true;
  const restore = document.createElement('button');
  restore.type = 'button';
  restore.textContent = copy.rendering.restore;
  restore.disabled = true;
  renderingActions.append(apply, restore);
  const renderingStatus = document.createElement('p');
  renderingStatus.setAttribute('role', 'status');
  const idHint = document.createElement('p');
  idHint.className = 'technical';
  idHint.textContent = copy.debug.idHint;
  batchDetails.append(batchSummary, idHint, batchList, trialStatus, renderingActions, renderingStatus, trialList);
  body.append(diagnostic, segmentDetail, batchDetails);
  panel.append(controls, guide, body);
  if (showLegacyQueue) panel.append(queueSummary, segments);
  shadow.append(style, layer, panel);

  const visible = new Set<Element>();
  let selection: { element: Element; display: DomDisplayInspection; point?: { node: Text; offset: number } } | undefined;
  let renderedCount = -1;
  let lastBatchId: string | undefined;
  let renderedBatchId: string | undefined;
  let renderedSegmentId: string | undefined;
  let recentBatches: BatchSummary[] = [];
  const batchBySegmentId = new Map<string, BatchSummary>();
  const segmentById = new Map<string, TranslationSegment>();
  let selectedId: string | undefined;
  let detailKey = '';
  let highlightedRange: Range | undefined;
  let highlightedContainer: Element | undefined;
  const expandedBatches = new Set<string>();
  let frame = 0;
  let trialController: AbortController | undefined;
  let trialResult: { segments: TranslationSegment[]; translations: PageBatchTranslation[] } | undefined;
  let applied = false;
  const renderer = createPageTranslationRenderer();
  const segmentResults = createSegmentResults();

  function frameRect(element: Element) {
    const rect = element.getBoundingClientRect();
    const left = Math.max(0, rect.left);
    const top = Math.max(0, rect.top);
    const width = Math.min(view.innerWidth, rect.right) - left;
    const height = Math.min(view.innerHeight, rect.bottom) - top;
    return width >= 1 && height >= 1 ? { left, top, width, height } : undefined;
  }

  function createFrame(bounds: NonNullable<ReturnType<typeof frameRect>>, className: string) {
    const { left, top, width, height } = bounds;
    const box = document.createElement('div');
    box.className = className;
    box.style.cssText = `left:${left}px;top:${top}px;width:${width}px;height:${height}px`;
    return box;
  }

  function draw() {
    frame = 0;
    const boxes = document.createDocumentFragment();
    let drawn = 0;
    for (const element of visible) {
      if (drawn >= frameLimit) break;
      const bounds = frameRect(element);
      if (!bounds) continue;
      const region = byElement.get(element);
      if (!region) continue;
      drawn++;
      const box = createFrame(bounds, 'region');
      box.style.setProperty('--color', colors[region.kind]);
      const label = document.createElement('span');
      label.className = 'label';
      label.textContent = region.kind === 'navigation' ? copy.domTranslationOnly : copy.excluded;
      box.append(label);
      boxes.append(box);
    }

    const selected = selection?.element;
    if (selectedId) {
      const segment = segmentById.get(selectedId);
      if (!segment || !queue.isCurrent(segment)) {
        highlightedRange = undefined;
        highlightedContainer = undefined;
      }
    }
    const selectedBounds = selected?.isConnected ? frameRect(selected) : undefined;
    if (selectedBounds && !highlightedRange && !highlightedContainer) boxes.append(createFrame(selectedBounds, 'region inspection-frame'));
    if (highlightedRange?.commonAncestorContainer.isConnected) {
      for (const rect of highlightedRange.getClientRects()) {
        if (rect.bottom > 0 && rect.top < view.innerHeight && rect.right > 0 && rect.left < view.innerWidth)
          boxes.append(createFrame(rect, 'region inspection-frame'));
      }
    }
    const containerBounds = highlightedContainer?.isConnected ? frameRect(highlightedContainer) : undefined;
    if (containerBounds) boxes.append(createFrame(containerBounds, 'region inspection-frame'));
    layer.replaceChildren(boxes);
  }

  function scheduleDraw() {
    if (!frame) frame = view.requestAnimationFrame(draw);
  }

  const observer = new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (entry.isIntersecting && byElement.has(entry.target)) visible.add(entry.target);
      else visible.delete(entry.target);
    }
    scheduleDraw();
  });

  // 预览记录与查询
  function rememberBatches(batches: readonly BatchSample[]) {
    const existing = new Map(recentBatches.map(batch => [batch.id, batch]));
    for (const batch of batches) existing.set(batch.id, { ...batch, segmentIds: batch.items.map(item => item.id) });
    recentBatches = [...existing.values()].slice(-previewBatchLimit);
    batchBySegmentId.clear();
    segmentById.clear();
    for (const batch of recentBatches) for (const segment of batch.items) {
      batchBySegmentId.set(segment.id, batch);
      segmentById.set(segment.id, segment);
    }
    for (const id of expandedBatches) if (!recentBatches.some(batch => batch.id === id)) expandedBatches.delete(id);
  }

  function clearPreviewRecords() {
    recentBatches = [];
    batchBySegmentId.clear();
    segmentById.clear();
    expandedBatches.clear();
    selectedId = undefined;
    detailKey = '';
    highlightedRange = undefined;
    highlightedContainer = undefined;
  }

  // 诊断解释
  function elementLabel(element: Element) {
    const role = element.getAttribute('role');
    const classes = Array.from(element.classList).slice(0, 2).join(' ');
    return `<${element.localName}${element.id ? ` id="${element.id}"` : ''}${classes ? ` class="${classes}"` : ''}${role ? ` role="${role}"` : ''}>`;
  }

  function explainBlock(block: PageSegmentBlock) {
    const evidence = block.evidence;
    const condition = evidence?.condition;
    let explanation = condition && condition in copy.debug
      ? copy.debug[condition] : copy.debug.fallback;
    const element = evidence?.element;
    if (condition === 'ancestor' && element) {
      const role = element.getAttribute('role');
      const tag = element.localName;
      if (tag === 'a' || role === 'link') explanation = copy.debug.link;
      else if (['button', 'menuitem', 'tab'].includes(role ?? '') || tag === 'button') explanation = copy.debug.button;
      else if (['textarea', 'select', 'option'].includes(tag) || element.matches('[contenteditable]:not([contenteditable="false"])')) explanation = copy.debug.editable;
      else if (tag === 'table' || role === 'grid' || role === 'table') explanation = copy.debug.table;
      else if (tag === 'summary') explanation = copy.debug.disclosure;
    }
    explanation = explanation.replace('{element}', element ? elementLabel(element) : '')
      .replace('{actual}', String(evidence?.actual ?? ''))
      .replace('{limit}', String(evidence?.limit ?? ''));
    return [copy.eligibility.reasons[block.reason], explanation];
  }

  function showSegmentDetail(id: string, block?: PageSegmentBlock) {
    selectedId = id;
    segmentDetail.hidden = false;
    const segment = segmentById.get(id);
    const batchId = batchBySegmentId.get(id)?.id;
    const key = JSON.stringify([id, batchId, segment?.original, segment && queue.isCurrent(segment), block?.reason,
      block?.detail, block?.evidence?.condition, block?.evidence?.actual, block?.evidence?.limit]);
    if (key === detailKey) return;
    detailKey = key;
    const title = document.createElement('strong');
    title.className = 'detail-heading';
    title.textContent = `${copy.debug.detail} · ${id}${batchId ? ` (${copy.debug.belongs.replace('{batch}', batchId)})` : ''}`;
    const source = document.createElement('div');
    source.className = 'segment-text';
    source.textContent = segment?.original ?? copy.debug.stale;
    const actions = document.createElement('div');
    actions.className = 'controls';
    const locate = document.createElement('button');
    locate.type = 'button';
    locate.textContent = copy.debug.locate;
    locate.disabled = !segment || !queue.isCurrent(segment) || block?.reason === 'stale';
    locate.addEventListener('click', () => locateSegment(id));
    actions.append(locate);
    const result = document.createElement('div');
    const current = segment && queue.isCurrent(segment) && block?.reason !== 'stale';
    const effectiveBlock = current ? block : { reason: 'stale' as const };
    result.className = effectiveBlock ? 'diagnosis' : '';
    result.textContent = effectiveBlock
      ? '' : copy.eligibility.passed;
    if (effectiveBlock) {
      const conclusion = document.createElement('strong');
      const element = effectiveBlock.evidence?.element;
      const role = element?.getAttribute('role');
      const reason = effectiveBlock.evidence?.condition === 'ancestor' && element
        ? element.localName === 'a' || role === 'link' ? copy.debug.linkReason
          : element.localName === 'button' || ['button', 'menuitem', 'tab'].includes(role ?? '') ? copy.debug.buttonReason
          : ['textarea', 'select', 'option'].includes(element.localName) || element.matches('[contenteditable]:not([contenteditable="false"])') ? copy.debug.editableReason
          : element.localName === 'table' || ['table', 'grid'].includes(role ?? '') ? copy.debug.tableReason
          : element.localName === 'summary' ? copy.debug.disclosureReason : copy.eligibility.reasons[effectiveBlock.reason]
        : copy.eligibility.reasons[effectiveBlock.reason];
      conclusion.textContent = `${copy.eligibility.blocked} · ${reason}`;
      const explanation = document.createElement('p');
      explanation.textContent = explainBlock(effectiveBlock)[1] ?? '';
      result.append(conclusion, explanation);
    }
    const detailHeader = document.createElement('div');
    detailHeader.className = 'detail-header';
    detailHeader.append(title, actions);
    segmentDetail.replaceChildren(detailHeader, source, result);
    const element = effectiveBlock?.evidence?.element;
    if (element) {
      const matched = document.createElement('p');
      matched.textContent = `${copy.debug.element}: ${elementLabel(element)}`;
      if (effectiveBlock?.evidence?.constraints?.length) {
        matched.textContent += ` · ${effectiveBlock.evidence.constraints.join(', ')}`;
      }
      const locateContainer = document.createElement('button');
      locateContainer.type = 'button';
      locateContainer.textContent = copy.debug.locateContainer;
      locateContainer.disabled = !current || !element.isConnected;
      locateContainer.addEventListener('click', () => locateSegment(id, element));
      const matchedRow = document.createElement('div');
      matchedRow.className = 'matched-row';
      matchedRow.append(matched, locateContainer);
      segmentDetail.append(matchedRow);
    }
    if (segment) {
      const technical = document.createElement('details');
      const heading = document.createElement('summary');
      heading.textContent = copy.debug.structureTitle;
      const fields = document.createElement('dl');
      fields.className = 'technical-fields';
      function field(label: string, value: string) {
        const term = document.createElement('dt');
        const description = document.createElement('dd');
        term.textContent = label;
        description.textContent = value;
        fields.append(term, description);
      }
      field(copy.debug.sourceElement, elementLabel(segment.root));
      field(copy.debug.displayMode, segment.display === 'translationOnly' ? copy.domTranslationOnly : copy.domDefault);
      if (element) field(copy.debug.matchedElement, elementLabel(element));
      if (effectiveBlock) field(copy.debug.reason, explainBlock(effectiveBlock).join(' · '));
      technical.append(heading, fields);
      const style = element?.isConnected ? view.getComputedStyle(element) : undefined;
      if (style) {
        const hint = document.createElement('p');
        hint.textContent = copy.debug.layoutHint;
        const layout = document.createElement('pre');
        layout.className = 'technical';
        layout.textContent = `display: ${style.display}\nposition: ${style.position}\nfloat: ${style.cssFloat}\noverflow: ${style.overflow}`;
        technical.append(hint, layout);
      }
      const model = document.createElement('details');
      const modelHeading = document.createElement('summary');
      modelHeading.textContent = copy.debug.modelTitle;
      const modelHint = document.createElement('p');
      modelHint.textContent = copy.debug.modelHint;
      const input = document.createElement('pre');
      input.className = 'technical model-input';
      input.textContent = segment.text;
      model.append(modelHeading, modelHint, input);
      segmentDetail.append(technical, model);
    }
  }

  // 定位与高亮
  function locateSegment(id: string, container?: Element) {
    const segment = segmentById.get(id);
    if (!segment || !queue.isCurrent(segment) || getPageSegmentBlock(segment)?.reason === 'stale' || (container && !container.isConnected)) {
      showSegmentDetail(id, { reason: 'stale' });
      return;
    }
    highlightedRange = container ? undefined : segment.range;
    highlightedContainer = container;
    (container ?? segment.anchor).scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
    scheduleDraw();
  }

  function selectSegment(id: string) {
    const segment = segmentById.get(id);
    if (!segment) return;
    selection = undefined;
    diagnostic.hidden = true;
    showSegmentDetail(id, getPageSegmentBlock(segment));
    showBatches(id);
    locateSegment(id);
  }

  function describeSelection() {
    if (!selection) {
      showBatches(selectedId);
      if (selectedId && (!segmentById.has(selectedId) || !queue.isCurrent(segmentById.get(selectedId)!))) showSegmentDetail(selectedId, { reason: 'stale' });
      return;
    }
    const { element, display } = selection;
    const tag = `<${element.localName}>`;
    const parts = [tag];
    let segmentId: string | undefined;
    if (display.kind === 'excluded') {
      const reason = copy.reasons[display.reason];
      parts.push(copy.excluded, display.rule ? `${reason} (${display.rule})` : reason);
    } else {
      const descriptions = {
        bilingual: copy.domDefault,
        translationOnly: copy.domTranslationOnly,
        empty: copy.domNoText,
      };
      parts.push(descriptions[display.kind]);
      if (isIgnoredSegmentElement(element)) {
        parts.push(copy.segmentStatus.ignored);
      } else {
        const status = queue.inspect(element, selection.point);
        parts.push(copy.segmentStatus[status.kind]);
        if (status.kind === 'queued') {
          segmentId = status.id;
          parts.push(status.id, copy[status.zone]);
          if (!batchBySegmentId.has(status.id)) parts.push(copy.debug.unavailable);
        }
        if (status.kind === 'filtered') parts.push(copy.segmentFilterReasons[status.reason]);
      }
    }
    const text = parts.join(' · ');
    diagnostic.hidden = !!segmentId && segmentById.has(segmentId);
    if (diagnostic.textContent !== text) diagnostic.textContent = text;
    if (segmentId && segmentById.has(segmentId)) showSegmentDetail(segmentId, getPageSegmentBlock(segmentById.get(segmentId)!));
    else { selectedId = undefined; segmentDetail.hidden = true; }
    showBatches(segmentId);
  }

  function inspectClick(event: MouseEvent) {
    if (!(event.target instanceof Element) || event.composedPath().includes(host)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    const element = event.target;
    const caret = document.caretRangeFromPoint?.(event.clientX, event.clientY);
    const node = caret?.startContainer;
    let point: { node: Text; offset: number } | undefined;
    if (caret && node instanceof Text && element.contains(node)) {
      const range = document.createRange();
      for (const offset of [caret.startOffset, caret.startOffset - 1]) {
        if (offset < 0 || offset >= node.length) continue;
        range.setStart(node, offset);
        range.setEnd(node, offset + 1);
        if (Array.from(range.getClientRects()).some(rect =>
          event.clientX >= rect.left && event.clientX <= rect.right
          && event.clientY >= rect.top && event.clientY <= rect.bottom)) {
          point = { node, offset };
          break;
        }
      }
    }
    selectedId = undefined;
    highlightedRange = undefined;
    highlightedContainer = undefined;
    selection = { element, display: dom.inspect(element), point };
    diagnostic.hidden = false;
    describeSelection();
    scheduleDraw();
  }

  function setInspecting(active: boolean) {
    inspect.setAttribute('aria-pressed', String(active));
    inspect.textContent = active ? copy.debug.exitInspect : copy.inspect;
    if (active) {
      diagnostic.hidden = false;
      diagnostic.textContent = copy.inspectHint;
      view.addEventListener('click', inspectClick, true);
    } else {
      diagnostic.hidden = true;
      view.removeEventListener('click', inspectClick, true);
      if (selection) {
        selection = undefined;
        selectedId = undefined;
        segmentDetail.hidden = true;
        highlightedRange = undefined;
        highlightedContainer = undefined;
        showBatches();
        scheduleDraw();
      }
    }
  }

  inspect.addEventListener('click', () => setInspecting(inspect.getAttribute('aria-pressed') !== 'true'));

  function closeOnEscape(event: KeyboardEvent) {
    if (event.key !== 'Escape') return;
    if (inspect.getAttribute('aria-pressed') === 'true') setInspecting(false);
    else dispose();
  }

  function dispose() {
    setInspecting(false);
    observer.disconnect();
    queue.dispose();
    segmentResults.clear();
    clearPreviewRecords();
    selection = undefined;
    trialResult = undefined;
    trialController?.abort();
    renderer.restore();
    if (frame) view.cancelAnimationFrame(frame);
    view.removeEventListener('scroll', scheduleDraw, true);
    view.removeEventListener('resize', scheduleDraw);
    view.removeEventListener('keydown', closeOnEscape);
    visible.clear();
    byElement.clear();
    host.remove();
  }

  close.addEventListener('click', dispose);
  view.addEventListener('scroll', scheduleDraw, { capture: true, passive: true });
  view.addEventListener('resize', scheduleDraw);
  view.addEventListener('keydown', closeOnEscape);
  document.documentElement.append(host);
  summary.textContent = [
    `${copy.navigation} ${dom.navigation.size}`,
    `${copy.excluded} ${dom.regions.length - dom.navigation.size}`,
    copy.domDefault,
    `${preview.domMs.toFixed(1)} ms`,
  ].join(' · ');
  function syncButtons() {
    for (const button of batchList.querySelectorAll<HTMLButtonElement>('button[data-trial]')) {
      button.disabled = applied || !!trialController || !queue.trialSegments(button.dataset.batchId!);
    }
    apply.disabled = applied || !!trialController || !trialResult;
    restore.disabled = !applied;
  }

  apply.addEventListener('click', () => {
    if (!trialResult || applied || trialController) return;
    queue.setPaused(true);
    segmentResults.prune();
    const translations = new Map(trialResult.translations.map(result => [result.id, result]));
    const completed = trialResult.segments.flatMap(segment => {
      const translation = translations.get(segment.id);
      return translation ? segmentResults.collect(segment, translation) ?? [] : [];
    });
    const result = renderer.apply(completed.map(entry => entry.segment), completed.map(entry => entry.result));
    applied = result.applied > 0;
    if (!applied) queue.setPaused(false);
    const details = result.skipped.map(({ id, reason }) => `${id} ${copy.rendering.skipped[reason]}`);
    renderingStatus.textContent = [copy.rendering.applied.replace('{count}', String(result.applied)), ...details, ...(segmentResults.pendingCount ? [copy.rendering.pendingFragments] : [])].join(' · ');
    syncButtons();
    scheduleDraw();
  });

  restore.addEventListener('click', () => {
    if (!applied) return;
    const preserved = renderer.restore();
    applied = false;
    queue.setPaused(false);
    renderingStatus.textContent = preserved
      ? copy.rendering.restorePreserved.replace('{count}', String(preserved)) : copy.rendering.restored;
    syncButtons();
    scheduleDraw();
  });

  async function trial(batchId: string) {
    if (trialController || applied) return;
    const segments = queue.trialSegments(batchId);
    trialResult = undefined;
    renderingStatus.textContent = '';
    trialList.replaceChildren();
    syncButtons();
    if (!segments) {
      trialStatus.textContent = copy.batchTrial.moved;
      return;
    }
    const items = segments.map(({ id, text }) => ({ id, text }));
    const controller = new AbortController();
    trialController = controller;
    syncButtons();
    trialStatus.textContent = `${batchId} · ${copy.batchTrial.running}`;
    try {
      const event = await preview.trialBatch(items, controller.signal);
      if (controller.signal.aborted) return;
      if (event.type === 'failed') {
        trialStatus.textContent = `${batchId} · ${copy.batchTrial.errors[event.error]}`;
        return;
      }
      const { result } = event;
      if (result.items.length) trialResult = { segments, translations: result.items };
      const stats = copy.batchTrial.summary
        .replace('{done}', String(result.items.length)).replace('{total}', String(items.length))
        .replace('{duration}', String(result.elapsedMs)).replace('{attempts}', String(result.attempts));
      const usage = result.usage ? copy.batchTrial.usage.replace('{tokens}', String(result.usage.totalTokens))
        : copy.batchTrial.usageUnavailable;
      const status = [batchId, stats, usage];
      if (result.missingIds.length) status.push(`${copy.batchTrial.missing} ${result.missingIds.join(', ')}`);
      if (result.error) status.push(copy.batchTrial.errors[result.error]);
      trialStatus.textContent = status.join(' · ');
      const source = new Map(items.map(item => [item.id, item.text]));
      trialList.replaceChildren(...result.items.map(item => {
        const row = document.createElement('li');
        const label = document.createElement('strong');
        label.textContent = item.id;
        const original = document.createElement('div');
        original.className = 'segment-text';
        original.textContent = `${copy.batchTrial.original} ${source.get(item.id) ?? ''}`;
        const translated = document.createElement('div');
        translated.className = 'segment-text';
        translated.textContent = `${copy.batchTrial.translation} ${item.translation}`;
        row.append(label, original, translated);
        return row;
      }));
    } catch {
      if (!controller.signal.aborted) trialStatus.textContent = copy.batchTrial.errors.unknown;
    } finally {
      trialController = undefined;
      if (!controller.signal.aborted) syncButtons();
    }
  }

  function showBatches(segmentId?: string) {
    const selected = segmentId ? batchBySegmentId.get(segmentId) : undefined;
    const highlightedId = selected ? segmentId : undefined;
    if (lastBatchId === renderedBatchId && highlightedId === renderedSegmentId) return;
    const selectionChanged = highlightedId !== renderedSegmentId;
    renderedBatchId = lastBatchId;
    renderedSegmentId = highlightedId;
    const visibleBatches = selected
      ? [selected, ...recentBatches.filter(batch => batch.id !== selected.id)].slice(0, 12)
      : recentBatches.slice(-12).reverse();
    const batchRows = visibleBatches.map(batch => {
      const row = document.createElement('li');
      const count = copy.batchSegments.replace('{count}', String(batch.segmentIds.length));
      const tokens = copy.batchTokens.replace('{count}', String(batch.estimatedTokens));
      const details = document.createElement('details');
      details.className = 'batch';
      details.open = batch === selected || expandedBatches.has(batch.id);
      details.addEventListener('toggle', () => {
        if (!details.isConnected) return;
        if (details.open) expandedBatches.add(batch.id);
        else expandedBatches.delete(batch.id);
      });
      const heading = document.createElement('summary');
      heading.textContent = [copy.debug.batchLabel.replace('{batch}', batch.id), copy[batch.zone], count, tokens].join(' · ');
      const trigger = document.createElement('p');
      trigger.className = 'technical';
      trigger.textContent = copy.batchTriggers[batch.trigger];
      details.append(heading, trigger);
      for (const segment of batch.items) {
        const choice = document.createElement('button');
        choice.type = 'button';
        choice.className = 'segment-choice';
        choice.setAttribute('aria-pressed', String(segment.id === highlightedId));
        const text = segment.original.replace(/\s+/gu, ' ').trim();
        const number = document.createElement('span');
        number.className = 'segment-number';
        number.textContent = segment.id;
        const excerpt = document.createElement('span');
        excerpt.className = 'segment-excerpt';
        excerpt.textContent = text;
        choice.append(number, excerpt);
        choice.addEventListener('click', () => selectSegment(segment.id));
        details.append(choice);
      }
      row.append(details);
      if (batch.zone === 'viewport') {
        const action = document.createElement('button');
        action.type = 'button';
        action.setAttribute('data-trial', '');
        action.dataset.batchId = batch.id;
        action.textContent = copy.batchTrial.action;
        action.disabled = applied || !!trialController || !queue.trialSegments(batch.id);
        action.addEventListener('click', event => {
          if (event.isTrusted) void trial(batch.id);
        });
        const batchActions = document.createElement('div');
        batchActions.className = 'batch-actions';
        batchActions.append(action);
        details.append(batchActions);
      }
      return row;
    });
    batchList.replaceChildren(...batchRows);
    if (selected && selectionChanged) {
      batchDetails.open = true;
      batchList.scrollTop = 0;
      body.scrollTop = 0;
    }
  }

  function showQueue({ queued, samples, batches }: QueuePreview) {
    const latest = batches.at(-1);
    if (latest && latest.id !== lastBatchId) {
      lastBatchId = latest.id;
      rememberBatches(batches);
    }
    describeSelection();
    if (!showLegacyQueue || queued === renderedCount) return;
    renderedCount = queued;
    queueSummary.textContent = `${copy.queued} ${queued}`;
    const rows = samples.map(({ segment, zone }) => {
      const row = document.createElement('li');
      const details = document.createElement('strong');
      const display = segment.display === 'translationOnly' ? copy.domTranslationOnly : copy.domDefault;
      details.textContent = `${segment.id} · ${copy[zone]} · ${display}`;
      const text = document.createElement('div');
      text.className = 'segment-text';
      text.textContent = segment.text.length > 240 ? `${segment.text.slice(0, 240)}…` : segment.text;
      row.append(details, text);
      return row;
    });
    segments.replaceChildren(...rows);
  }

  showQueue({ queued: 0, samples: [], batches: [] });
  const queue = preview.startQueue(showQueue);
  for (const element of byElement.keys()) observer.observe(element);
  scheduleDraw();
  return dispose;
}
