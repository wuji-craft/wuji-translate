import { NORMALIZER_VERSION, SUBTITLE_CHUNK_SIZE, SUBTITLE_DIRECT_MAX_CUES, SUBTITLE_INPUT_BUDGET, type SubtitleCue, type SubtitleRequest } from '@/shared/subtitles';
import { subtitleTokens } from '@/shared/subtitle-prompt';
const ASR_TAG = '\\[(?:music|applause|laughter|cheering|singing|音乐|掌声|笑声|欢呼|唱歌)\\]';
const ASR_ONLY_SOUND_TAG = new RegExp(`^(?:\\s*(?:${ASR_TAG}|♪)+\\s*)+$`, 'iu');
const ASR_LEADING_SOUND_TAG = new RegExp(`^(?:${ASR_TAG}(?:[,，]\\s*|\\s+))+`, 'iu');
const ASR_TRAILING_SOUND_TAG = new RegExp(`(?:(?:[,，]\\s*|\\s+)${ASR_TAG})+$`, 'iu');
export function normalizeCues(cues: SubtitleCue[], automatic = false, platform = ''): SubtitleCue[] {
    const result: SubtitleCue[] = [];
    const windows = new Map<number | undefined, SubtitleCue>();
    for (const c of cues.slice().sort((a, b) => a.startMs - b.startMs)) {
        let text = typeof c.text === 'string' ? c.text.replace(/\s+/gu, ' ').trim() : '';
        if (!text || text.length > 4000 || !Number.isFinite(c.startMs) || !Number.isFinite(c.endMs) || c.startMs < 0 || c.endMs <= c.startMs)
            continue;
        const previous = result.at(-1);
        // ASR 同窗口只保留当前条目
        const old = automatic ? windows.get(c.windowId) : undefined;
        const overlapping = !!old && c.startMs > old.startMs && c.startMs < old.endMs;
        if (overlapping)
            old!.endMs = c.startMs;
        if (automatic && platform === 'youtube') {
            if (ASR_ONLY_SOUND_TAG.test(text)) {
                windows.delete(c.windowId);
                continue;
            }
            text = text.replace(ASR_LEADING_SOUND_TAG, '').replace(ASR_TRAILING_SOUND_TAG, '').trim();
            if (!text) {
                windows.delete(c.windowId);
                continue;
            }
        }
        // 仅去除相同时间重复
        if (previous?.text === text && previous.startMs === c.startMs && previous.endMs === c.endMs)
            continue;
        if (automatic && previous && c.startMs === previous.startMs && c.endMs >= previous.endMs && text.startsWith(previous.text)) {
            previous.text = text;
            previous.endMs = c.endMs;
            previous.originalIds?.push(c.id);
            continue;
        }
        if (automatic && !overlapping && !c.replacesPrevious && previous && previous.windowId === c.windowId && c.startMs >= previous.endMs && c.startMs - previous.endMs <= 180
            && c.endMs - previous.startMs <= 6500 && previous.text.length + text.length <= 160
            && !/[.!?。！？]$/u.test(previous.text) && previous.text !== text) {
            previous.text += ' ' + text;
            previous.endMs = c.endMs;
            previous.originalIds?.push(c.id);
            continue;
        }
        const next = { ...c, text, originalIds: c.originalIds ?? [c.id], id: `${NORMALIZER_VERSION}:${result.length}` };
        result.push(next);
        if (automatic)
            windows.set(c.windowId, next);
    }
    return result;
}
export function splitSubtitles(base: SubtitleRequest, complete: boolean): SubtitleCue[][] {
    if (complete && base.items.length <= SUBTITLE_DIRECT_MAX_CUES && subtitleTokens(base) <= SUBTITLE_INPUT_BUDGET)
        return [base.items];
    const chunks: SubtitleCue[][] = [];
    let current: SubtitleCue[] = [];
    for (const c of base.items) {
        if (current.length && (current.length >= SUBTITLE_CHUNK_SIZE || subtitleTokens({ ...base, items: [...current, c] }) > SUBTITLE_INPUT_BUDGET)) {
            chunks.push(current);
            current = [];
        }
        current.push(c);
    }
    if (current.length)
        chunks.push(current);
    return chunks;
}
