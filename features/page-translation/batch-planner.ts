// 合批预演
import { pageBatchInputBudget, pageBatchNavigationLimit, pageBatchPrefetchLimit, pageBatchViewportLimit } from '@/shared/page-batch';
import type { TranslationSegment } from './segments';
import { estimatePageBatchTokens, pageBatchPreviewReserve } from '@/shared/page-batch-prompt';
export type BatchZone = 'viewport' | 'prefetch';
export type BatchTrigger = 'count' | 'budget' | 'timeout';

export interface BatchSample {
  id: string;
  zone: BatchZone;
  items: TranslationSegment[];
  estimatedTokens: number;
  trigger: BatchTrigger;
}

const policies = {
  viewport: { sendThreshold: pageBatchViewportLimit, waitMs: 45 },
  prefetch: { sendThreshold: pageBatchPrefetchLimit, waitMs: 140 },
} satisfies Record<BatchZone, { sendThreshold: number; waitMs: number }>;
interface Pending {
  segment: TranslationSegment;
  estimatedTokens: number;
  waitingSince: number;
}

function estimateSegmentTokens(segment: Pick<TranslationSegment, 'id' | 'text'>): number {
  const { id, text } = segment;
  // 预算包含 JSON 转义
  return estimatePageBatchTokens(JSON.stringify({ id, text }) + ',');
}

export function canFitPageSegment(segment: Pick<TranslationSegment, 'id' | 'text'>): boolean {
  return segment.text.length <= 3500
    && estimateSegmentTokens(segment) + pageBatchPreviewReserve <= pageBatchInputBudget;
}

export function createBatchPlanner(
  zoneFor: (range: Range) => BatchZone | undefined,
  prioritizeBody = false,
  isCurrent: (segment: TranslationSegment) => boolean = () => true,
  isInteractive: (segment: TranslationSegment) => boolean = () => false,
) {
  const pending = new Map<string, Pending>();
  let batchCount = 0;

  function add(segment: TranslationSegment, now: number): boolean {
    const { id } = segment;
    const estimatedTokens = estimateSegmentTokens(segment);
    if (estimatedTokens + pageBatchPreviewReserve > pageBatchInputBudget) return false;
    pending.set(id, { segment, estimatedTokens, waitingSince: now });
    return true;
  }

  function next(now: number, allowPrefetch = true, allowNavigation = true): { batch?: BatchSample; nextAt?: number } {
    const lanes: Record<BatchZone, Pending[]> = { viewport: [], prefetch: [] };
    for (const item of pending.values()) {
      if (!item.segment.range.commonAncestorContainer.isConnected || !isCurrent(item.segment)) {
        pending.delete(item.segment.id);
        continue;
      }
      const zone = zoneFor(item.segment.range);
      if (zone) lanes[zone].push(item);
    }

    const zone = lanes.viewport.length ? 'viewport' : 'prefetch';
    if (zone === 'prefetch' && !allowPrefetch) return {};
    const lane = lanes[zone];
    const interactive = zone === 'viewport' ? lane.filter(item => isInteractive(item.segment)) : [];
    const body = !interactive.length && prioritizeBody && zone === 'viewport'
      ? lane.filter(item => item.segment.display === 'bilingual') : [];
    const preferred = interactive.length ? interactive : body;
    if (prioritizeBody && zone === 'viewport' && !preferred.length && !allowNavigation) return {};
    const items = preferred.length ? preferred : lane;
    const first = items[0];
    if (!first) return {};
    const { sendThreshold, waitMs } = policies[zone];
    const navigationBatch = zone === 'viewport'
      && items.every(item => item.segment.display === 'translationOnly');
    const maxSegments = navigationBatch ? pageBatchNavigationLimit : sendThreshold;
    const nextAt = first.waitingSince + waitMs;
    const selected: BatchSample['items'] = [];
    let estimatedTokens = pageBatchPreviewReserve;
    let trigger: BatchTrigger | undefined;

    for (const item of items) {
      if (estimatedTokens + item.estimatedTokens > pageBatchInputBudget) {
        trigger = 'budget';
        break;
      }
      selected.push(item.segment);
      estimatedTokens += item.estimatedTokens;
      if (selected.length === maxSegments) {
        trigger = 'count';
        break;
      }
      if (estimatedTokens === pageBatchInputBudget) {
        trigger = 'budget';
        break;
      }
    }

    if (!trigger && selected.length >= sendThreshold) trigger = 'count';
    if (!trigger && now < nextAt) return { nextAt };
    for (const { id } of selected) pending.delete(id);
    return {
      batch: { id: `b${++batchCount}`, zone, items: selected, estimatedTokens, trigger: trigger ?? 'timeout' },
      nextAt: lane.length > selected.length || (zone === 'viewport' && lanes.prefetch.length) ? now : undefined,
    };
  }

  return { add, next, clear: () => pending.clear() };
}
