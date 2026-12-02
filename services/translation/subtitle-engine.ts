import type { SubtitleRequest } from '@/shared/subtitles';
import { NORMALIZER_VERSION, SUBTITLE_INPUT_BUDGET } from '@/shared/subtitles';
import { serializeSubtitles, subtitleSystemPrompt, subtitleTokens } from '@/shared/subtitle-prompt';
import { estimatePageBatchTokens } from '@/shared/page-batch-prompt';
import type { MatchedTerminology } from '@/shared/glossary';
import { createPageTranslationCache } from './page-translation-cache';
import { recoverCompleteBatchItems } from './page-batch-engine';
import { requestPageBatchModel, resolveModel } from './model-client';
export async function translateSubtitles(r: SubtitleRequest, url: string, glossary: string, match: (texts: string[]) => Promise<MatchedTerminology[]>, signal: AbortSignal) {
    if (subtitleTokens(r) > SUBTITLE_INPUT_BUDGET)
        throw new Error('budget');
    const model = await resolveModel();
    const cache = createPageTranslationCache({ url, kind: 'subtitle', target: r.target, model: [model.config, model.jsonOutput], prompt: subtitleSystemPrompt, glossary });
    const key = (text: string) => JSON.stringify([r.meta.platform, r.meta.videoKey, r.source.trackKey, r.source.language, NORMALIZER_VERSION, text]);
    const stored = await cache.getMany(r.items.map(c => key(c.text)));
    const translations = new Map<string, string>();
    for (const c of r.items) {
        const hit = stored.get(key(c.text));
        if (hit !== undefined)
            translations.set(c.id, hit);
    }
    const cached = translations.size;
    let pending = r.items.filter(c => !translations.has(c.id));
    const fresh = new Map<string, string>();
    for (let attempt = 0; pending.length && attempt < 2; attempt++) {
        signal.throwIfAborted();
        const request = { ...r, items: pending };
        const terms: MatchedTerminology[] = [];
        for (const term of await match(pending.map(c => c.text))) {
            if (estimatePageBatchTokens(subtitleSystemPrompt) + estimatePageBatchTokens(serializeSubtitles(request, [...terms, term])) + 32 <= SUBTITLE_INPUT_BUDGET)
                terms.push(term);
        }
        const response = await requestPageBatchModel(model.config, model.apiKey, [{ role: 'system', content: subtitleSystemPrompt }, { role: 'user', content: serializeSubtitles(request, terms) }], signal, model.jsonOutput);
        if (response.refused || response.text.length > 60000)
            throw new Error('invalid-response');
        let items: unknown[] = [];
        const cleaned = response.text.replace(/^\s*```(?:json)?\s*/iu, '').replace(/\s*```\s*$/u, '');
        try {
            const value = JSON.parse(cleaned);
            if (Array.isArray(value.items))
                items = value.items;
        }
        catch {
            items = recoverCompleteBatchItems(cleaned);
        }
        const expected = new Set(pending.map(c => c.id));
        const seen = new Set<string>();
        const valid = new Map<string, string>();
        for (const item of items) {
            const c = item as {
                id?: string;
                translation?: string;
            };
            if (!c || typeof c.id !== 'string' || !expected.has(c.id))
                continue;
            if (seen.has(c.id)) {
                valid.delete(c.id);
                continue;
            }
            seen.add(c.id);
            if (typeof c.translation === 'string' && c.translation.trim() && c.translation.length <= 8000)
                valid.set(c.id, c.translation);
        }
        signal.throwIfAborted();
        for (const c of pending) {
            const t = valid.get(c.id);
            if (t) {
                translations.set(c.id, t);
                fresh.set(key(c.text), t);
            }
        }
        pending = pending.filter(c => !translations.has(c.id));
    }
    signal.throwIfAborted();
    if (fresh.size)
        await cache.putMany(fresh);
    return { items: [...translations].map(([id, translation]) => ({ id, translation })), cached, missingIds: pending.map(c => c.id) };
}
