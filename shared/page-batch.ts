import type { StatusPillCopy } from '@/features/page-translation/status-pill';
import type { AutoUpdateCopy } from '@/features/page-translation/auto-update-guard';
import type { ModelRequestErrorCode, ModelTokenUsage } from '@/services/translation/model-client';

import type { DisplayMode } from './settings.types';

export interface PagePillPosition {
  x: number;
  y: number;
}

export function isPagePillPosition(value: unknown): value is PagePillPosition {
  return !!value && typeof value === 'object' && 'x' in value && 'y' in value
    && typeof value.x === 'number' && value.x >= 0 && value.x <= 1
    && typeof value.y === 'number' && value.y >= 0 && value.y <= 1;
}

export const pagePillPositionMessage = 'page-translation:pill-position';

export const pageBatchPort = 'page-translation:batch-trial';
export const paragraphFullPageState = 'paragraph:full-page-state';
export const paragraphBatchPort = 'paragraph-translation:batch';
export const paragraphTitleLimit = 200;

export const translationOverlapEvent = 'wuji:translation-overlap';
export const pageTranslationRenderedEvent = 'wuji:page-translation-rendered';

export interface TranslationSourceRange {
  node: Text | Element;
  parent: Element | null;
  start: number;
  value: string;
}

export interface TranslationOverlapQuery {
  owner: 'page' | 'paragraph';
  sources: readonly TranslationSourceRange[];
  overlaps: boolean;
}

type TextSpan = { node: Text; start: number; end: number };

function sourceSpans(sources: readonly TranslationSourceRange[]): TextSpan[] | undefined {
  if (!Array.isArray(sources)) return;
  const spans: TextSpan[] = [];
  for (const source of sources) {
    if (!source || !(source.node instanceof Text || source.node instanceof Element)
      || !source.node.isConnected || source.node.parentElement !== source.parent
      || typeof source.value !== 'string' || !Number.isInteger(source.start) || source.start < 0) return;
    const { node, start, value } = source;
    if (node instanceof Text) {
      const end = start + value.length;
      if (end > node.length || node.data.slice(start, end) !== value) return;
      if (end > start) spans.push({ node, start, end });
    } else {
      if (start !== 0 || node.textContent !== value) return;
      const walker = node.ownerDocument.createTreeWalker(node, NodeFilter.SHOW_TEXT);
      for (let child = walker.nextNode(); child; child = walker.nextNode()) {
        const text = child as Text;
        if (text.length) spans.push({ node: text, start: 0, end: text.length });
      }
    }
  }
  return spans;
}

export function translationSourcesOverlap(
  left: readonly TranslationSourceRange[], right: readonly TranslationSourceRange[],
): boolean {
  const outer = sourceSpans(left);
  const inner = sourceSpans(right);
  if (!outer?.length || !inner?.length) return false;
  const byNode = new Map<Text, TextSpan[]>();
  for (const span of outer) {
    const entries = byNode.get(span.node);
    if (entries) entries.push(span);
    else byNode.set(span.node, [span]);
  }
  return inner.some(part => byNode.get(part.node)?.some(span => span.start < part.end && part.start < span.end));
}

export function hasOtherTranslation(
  document: Document, owner: TranslationOverlapQuery['owner'], sources: readonly TranslationSourceRange[],
): boolean {
  const detail: TranslationOverlapQuery = { owner, sources, overlaps: false };
  document.dispatchEvent(new CustomEvent<TranslationOverlapQuery>(translationOverlapEvent, { detail }));
  return detail.overlaps;
}

export interface ParagraphPageContext {
  title?: string;
  section_heading?: string;
}

export function isParagraphPageContext(value: unknown): value is ParagraphPageContext {
  return !!value && typeof value === 'object' && !Array.isArray(value)
    && Object.entries(value).every(([key, text]) =>
      (key === 'title' || key === 'section_heading') && typeof text === 'string'
      && text.length <= paragraphTitleLimit && !!text.trim());
}

export const pageScopePreviewCommand = 'debug-page-scope-preview';
export const pageSessionPort = 'page-translation:session';
export const pageSessionControl = 'page-translation:session-control';
export const pageSessionCommand = 'page-translation:session-command';
export const pageDisplayModeChanged = 'page-translation:display-mode-changed';
export const pageBatchViewportLimit = 8;
export const pageBatchNavigationLimit = 15;
export const pageBatchPrefetchLimit = 15;
export const pageBatchInputBudget = 1500;

export interface PageBatchItem {
  id: string;
  text: string;
  autoUpdate?: boolean;
}

export interface PageBatchTranslation {
  id: string;
  translation: string;
}

export type PageBatchError = ModelRequestErrorCode | 'refused' | 'budget';

export interface PageBatchResult {
  items: PageBatchTranslation[];
  missingIds: string[];
  blockedAutoIds?: string[];
  autoUpdatePaused?: boolean;
  elapsedMs: number;
  attempts: number;
  usage?: ModelTokenUsage;
  error?: PageBatchError;
}

export type PageBatchEvent =
  | { type: 'completed'; result: PageBatchResult }
  | { type: 'failed'; error: PageBatchError };
export type ParagraphBatchEvent = PageBatchEvent | { type: 'invalidated' };

export type PageSessionCommand = 'start' | 'stop' | 'status';
export type PageTranslationMode = 'full' | 'overview';
export const pageOverviewResumed = 'page-translation:overview-resumed';
export type PageSessionEvent = PageBatchEvent | { type: 'ready'; settingsKey: string; autoUpdateCopy: AutoUpdateCopy }
  | { type: 'reading-progress'; accepted: boolean }
  | { type: 'status-copy'; copy: StatusPillCopy; position?: PagePillPosition }
  | { type: 'auto-update-choice'; accepted: boolean; choice: 'continue' | 'stop' };
export interface PageSessionStatus {
  mode?: PageTranslationMode;
  state: 'idle' | 'starting' | 'translating' | 'waiting' | 'failed' | 'stopped';
  applied: number;
  skipped: number;
  displayMode?: DisplayMode;
  error?: PageBatchError | 'settings-changed';
}

export function pageRouteKey(url: string): string {
  const { origin, pathname, search } = new URL(url);
  return origin + pathname + search;
}

export function isPageBatchRequest(value: unknown, limit = pageBatchViewportLimit): value is { items: PageBatchItem[] } {
  if (!value || typeof value !== 'object' || !('items' in value) || !Array.isArray(value.items)
    || !value.items.length || value.items.length > limit) return false;
  const ids = new Set<string>();
  return value.items.every(item => {
    if (!item || typeof item !== 'object' || typeof item.id !== 'string' || !/^p[1-9]\d{0,11}$/u.test(item.id)
      || ids.has(item.id) || (item.autoUpdate !== undefined && typeof item.autoUpdate !== 'boolean') || typeof item.text !== 'string' || item.text.length > 3500 || !item.text.trim()) return false;
    ids.add(item.id);
    return true;
  });
}
