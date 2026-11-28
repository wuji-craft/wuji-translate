import type { AutoUpdateGuard } from '@/features/page-translation/auto-update-guard';
import type { PageTranslationCache } from './page-translation-cache';
import { ModelRequestError, requestPageBatchModel, resolveModel, type ModelTokenUsage } from './model-client';
import { pageBatchInputBudget, type PageBatchError, type PageBatchItem, type PageBatchResult, type PageBatchTranslation, type ParagraphPageContext } from '@/shared/page-batch';
import { estimatePageBatchTokens, pageBatchContextInstruction, pageBatchSystemEstimate, pageBatchSystemPrompt, serializePageBatch } from '@/shared/page-batch-prompt';
import type { MatchedTerminology } from '@/shared/glossary';

const maxReplyLength = 30_000;
const debugPageBatchPrompt = false; // 提示词日志
export const debugPageScopePreview = true; // 预览面板

// 仅恢复完整条目
export function recoverCompleteBatchItems(reply: string): unknown[] {
  const start = /^\s*\{\s*"items"\s*:\s*\[/u.exec(reply)?.[0].length;
  if (start === undefined) return [];
  const items: unknown[] = [];
  let cursor = start;

  while (cursor < reply.length) {
    while (/\s/u.test(reply[cursor] ?? '')) cursor++;
    if (reply[cursor] !== '{') break;
    const first = cursor;
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (; cursor < reply.length; cursor++) {
      const character = reply[cursor];
      if (inString) {
        if (escaped) escaped = false;
        else if (character === '\\') escaped = true;
        else if (character === '"') inString = false;
      } else if (character === '"') {
        inString = true;
      } else if (character === '{') {
        depth++;
      } else if (character === '}' && --depth === 0) {
        cursor++;
        break;
      }
    }
    if (depth !== 0) break;
    try {
      items.push(JSON.parse(reply.slice(first, cursor)) as unknown);
    } catch {
      break;
    }
    while (/\s/u.test(reply[cursor] ?? '')) cursor++;
    if (reply[cursor++] !== ',') break;
  }
  return items;
}

function readItems(reply: string): unknown[] {
  const cleaned = reply.replace(/^\s*```(?:json)?\s*/iu, '').replace(/\s*```\s*$/u, '');
  let value: unknown;
  try {
    value = JSON.parse(cleaned);
  } catch {
    return recoverCompleteBatchItems(cleaned);
  }
  return value && typeof value === 'object' && Object.keys(value).length === 1
    && 'items' in value && Array.isArray(value.items) ? value.items : [];
}

function placeholderSignature(text: string): string | undefined {
  const stack: string[] = [];
  const markers = new Set<string>();
  const signature: string[] = [];
  for (const [token, close, id, atom] of text.matchAll(/\\(?:\\|\[\/?\d+\/?\])|\[(\/?)(\d+)(\/?)\]/gu)) {
    if (!id) {
      signature.push(token);
    } else if (close) {
      if (atom || stack.pop() !== id) return;
    } else {
      if (markers.has(id)) return;
      markers.add(id);
      signature.push(`${token}@${stack.at(-1) ?? ''}`);
      if (!atom) stack.push(id);
    }
  }
  if (stack.length) return;
  return signature.sort().join('\n');
}

export function validatePageBatchReply(reply: string, source: readonly PageBatchItem[]): PageBatchTranslation[] {
  if (reply.length > maxReplyLength) return [];
  const expected = new Map(source.map(item => [item.id, item.text]));
  const seen = new Set<string>();
  const valid = new Map<string, PageBatchTranslation>();

  for (const item of readItems(reply)) {
    if (!item || typeof item !== 'object' || !('id' in item) || typeof item.id !== 'string'
      || !expected.has(item.id)) continue;
    const { id } = item;
    if (seen.has(id)) {
      valid.delete(id);
      continue;
    }
    seen.add(id);
    if (Object.keys(item).length !== 2 || !('translation' in item) || typeof item.translation !== 'string'
      || !item.translation.trim()) continue;
    const expectedSignature = placeholderSignature(expected.get(id)!);
    if (expectedSignature === undefined || placeholderSignature(item.translation) !== expectedSignature) continue;
    valid.set(id, { id, translation: item.translation });
  }
  return source.flatMap(({ id }) => valid.get(id) ?? []);
}

function buildPayload(
  target: string,
  items: readonly PageBatchItem[],
  terminology: readonly MatchedTerminology[],
  pageContext?: ParagraphPageContext,
) {
  const withinBudget = (payload: string) =>
    pageBatchSystemEstimate + estimatePageBatchTokens(payload) + 12 <= pageBatchInputBudget;
  let payload = serializePageBatch(target, items);
  if (!withinBudget(payload)) return;
  const included: MatchedTerminology[] = [];
  for (const term of terminology) {
    const next = serializePageBatch(target, items, [...included, term]);
    if (withinBudget(next)) {
      included.push(term);
      payload = next;
    }
  }
  if (pageContext) {
    const systemPrompt = pageBatchSystemPrompt + pageBatchContextInstruction;
    const withContext = serializePageBatch(target, items, included, pageContext);
    if (estimatePageBatchTokens(systemPrompt) + estimatePageBatchTokens(withContext) + 12 <= pageBatchInputBudget) {
      return { systemPrompt, payload: withContext };
    }
  }
  return { systemPrompt: pageBatchSystemPrompt, payload };
}

export async function translatePageBatch(
  items: PageBatchItem[],
  target: string,
  matchTerminology: (texts: string[]) => Promise<MatchedTerminology[]>,
  signal: AbortSignal,
  sessionModel?: Awaited<ReturnType<typeof resolveModel>>,
  cache?: PageTranslationCache,
  guard?: AutoUpdateGuard,
  pageContext?: ParagraphPageContext,
): Promise<PageBatchResult> {
  if (!pageContext?.title && !pageContext?.section_heading) pageContext = undefined;
  if (!cache) return translateUncachedBatch(items, target, matchTerminology, signal, sessionModel, guard, pageContext);

  // 上下文只参与生成
  const cacheKey = (text: string) => text;

  const started = performance.now();
  const unique = new Map<string, PageBatchItem>();
  for (const item of items) {
    const key = cacheKey(item.text);
    const previous = unique.get(key);
    if (!previous || (previous.autoUpdate && !item.autoUpdate)) unique.set(key, item);
  }
  const translations = await cache.getMany([...unique.keys()]);
  signal.throwIfAborted();
  const misses = [...unique.values()].filter(item => !translations.has(cacheKey(item.text)));
  const result: PageBatchResult = misses.length
    ? await translateUncachedBatch(misses, target, matchTerminology, signal, sessionModel, guard, pageContext)
    : { items: [], missingIds: [], attempts: 0, elapsedMs: 0 };

  const validated = new Map(result.items.map(item => [item.id, item.translation]));
  const fresh = new Map<string, string>();
  for (const { id, text } of misses) {
    const translation = validated.get(id);
    if (translation === undefined) continue;
    fresh.set(cacheKey(text), translation);
    translations.set(cacheKey(text), translation);
  }
  signal.throwIfAborted();
  if (fresh.size) await cache.putMany(fresh);
  const resolved = items.flatMap(({ id, text }) => {
    const translation = translations.get(cacheKey(text));
    return translation === undefined ? [] : [{ id, translation }];
  });
  const blocked = new Set(result.blockedAutoIds);
  const blockedTexts = new Set(misses.filter(({ id }) => blocked.has(id)).map(({ text }) => text));
  return {
    ...result,
    blockedAutoIds: blocked.size ? items.filter(({ text }) => blockedTexts.has(text)).map(({ id }) => id) : undefined,
    items: resolved,
    missingIds: items.filter(({ text }) => !translations.has(cacheKey(text)) && !blockedTexts.has(text)).map(({ id }) => id),
    elapsedMs: Math.round(performance.now() - started),
  };
}

async function translateUncachedBatch(
  items: PageBatchItem[],
  target: string,
  matchTerminology: (texts: string[]) => Promise<MatchedTerminology[]>,
  signal: AbortSignal,
  sessionModel?: Awaited<ReturnType<typeof resolveModel>>,
  guard?: AutoUpdateGuard,
  pageContext?: ParagraphPageContext,
): Promise<PageBatchResult> {
  const started = performance.now();
  const results = new Map<string, PageBatchTranslation>();
  const model = sessionModel ?? await resolveModel();
  const usages: ModelTokenUsage[] = [];
  let attempts = 0;
  let error: PageBatchError | undefined;
  let remaining = items;
  const blockedAutoIds: string[] = [];
  let autoUpdatePaused = false;
  const deniedAutoUpdate = new Error('auto-update-paused');

  // 最多补请求一次
  while (remaining.length && attempts < 2) {
    try {
      let charge: (() => Promise<void>) | undefined;
      if (guard && remaining.some(item => item.autoUpdate)) {
        const state = await guard.check();
        if (state === 'allowed') {
          charge = async () => {
            if (signal.aborted) throw new ModelRequestError('timeout');
            if (!await guard.charge()) throw deniedAutoUpdate;
          };
        } else {
          autoUpdatePaused = state === 'paused';
          blockedAutoIds.push(...remaining.filter(item => item.autoUpdate).map(({ id }) => id));
          remaining = remaining.filter(item => !item.autoUpdate);
          if (!remaining.length) break;
        }
      }
      const terminology = await matchTerminology(remaining.map(item => item.text));
      if (signal.aborted) throw new ModelRequestError('timeout');
      const request = buildPayload(target, remaining, terminology, pageContext);
      if (!request) {
        error = 'budget';
        break;
      }
      const { systemPrompt, payload } = request;
      attempts++;
      const messages = [
        { role: 'system' as const, content: systemPrompt },
        { role: 'user' as const, content: payload },
      ];
      if (debugPageBatchPrompt) {
        console.log('[Wuji Translate] Page batch prompt', {
          attempt: attempts,
          segments: remaining.length,
          messages,
        });
      }
      const response = await requestPageBatchModel(model.config, model.apiKey, messages, signal, model.jsonOutput, charge);
      if (response.usage) usages.push(response.usage);
      if (response.refused) {
        error = 'refused';
        break;
      }
      for (const item of validatePageBatchReply(response.text, remaining)) results.set(item.id, item);
      remaining = remaining.filter(item => !results.has(item.id));
      if (!remaining.length) break;
      if (!response.text && response.finishReason !== 'length') {
        error = 'invalid-response';
        break;
      }
    } catch (cause) {
      if (cause === deniedAutoUpdate) {
        attempts--;
        autoUpdatePaused = await guard!.check() === 'paused';
        blockedAutoIds.push(...remaining.filter(item => item.autoUpdate).map(({ id }) => id));
        remaining = remaining.filter(item => !item.autoUpdate);
        continue;
      }
      error = cause instanceof ModelRequestError ? cause.code : 'unknown';
      break;
    }
  }

  const usage = attempts && usages.length === attempts ? usages.reduce((sum, entry) => ({
    inputTokens: sum.inputTokens + entry.inputTokens,
    outputTokens: sum.outputTokens + entry.outputTokens,
    totalTokens: sum.totalTokens + entry.totalTokens,
  }), { inputTokens: 0, outputTokens: 0, totalTokens: 0 }) : undefined;

  return {
    items: items.flatMap(({ id }) => results.get(id) ?? []),
    missingIds: remaining.map(({ id }) => id),
    blockedAutoIds: blockedAutoIds.length ? blockedAutoIds : undefined,
    autoUpdatePaused: autoUpdatePaused || undefined,
    elapsedMs: Math.round(performance.now() - started),
    attempts,
    usage,
    error: error ?? (remaining.length ? 'invalid-response' : undefined),
  };
}
