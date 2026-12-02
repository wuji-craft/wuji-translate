export const SUBTITLE_SOURCE_MAX_CHARS = 5000000;
export const SUBTITLE_SOURCE_CACHE_MAX_BYTES = 2500000;
export const SUBTITLE_SOURCE_CACHE_MAX_ENTRIES = 12;
export const SUBTITLE_DIRECT_MAX_CUES = 80;
export const SUBTITLE_CHUNK_SIZE = 35;
export const VIDEO_SWITCH_DEBOUNCE_MS = 400;
export const SUBTITLE_INPUT_BUDGET = 3500;
export const SUBTITLE_PORT = 'video-subtitle-batch';
export const SUBTITLE_BRIDGE = 'wuji:subtitles:v1';
export const SUBTITLE_PREFS = 'subtitle:preferences';
export const SUBTITLE_DEFAULT_POSITION = 7;
export const NORMALIZER_VERSION = 3;
export interface SubtitleCue {
    id: string;
    startMs: number;
    endMs: number;
    text: string;
    originalIds?: string[];
    windowId?: number;
    replacesPrevious?: boolean;
}
export interface SubtitleSource {
    videoKey: string;
    trackKey: string;
    language: string;
    automatic: boolean;
    complete: boolean;
    cues: SubtitleCue[];
}
export interface VideoMeta {
    platform: string;
    videoKey: string;
    title: string;
    channel: string;
}
export type SubtitleMode = 'bilingual' | 'translation-only' | 'original-only';
export type SubtitleBackdrop = 'pill' | 'outline';
export interface SubtitlePreferences {
    mode: SubtitleMode;
    scale: number;
    position: number;
    backdrop?: SubtitleBackdrop;
}
const SUBTITLE_MODES = new Set<SubtitleMode>(['bilingual', 'translation-only', 'original-only']);
const SUBTITLE_BACKDROPS = new Set<SubtitleBackdrop>(['pill', 'outline']);
export function isSubtitleMode(value: unknown): value is SubtitleMode {
    return typeof value === 'string' && SUBTITLE_MODES.has(value as SubtitleMode);
}
export function isSubtitleBackdrop(value: unknown): value is SubtitleBackdrop {
    return typeof value === 'string' && SUBTITLE_BACKDROPS.has(value as SubtitleBackdrop);
}
export function parseStrictSubtitlePreferences(value: unknown): Required<SubtitlePreferences> | undefined {
    if (!value || typeof value !== 'object' || Array.isArray(value))
        return undefined;
    const raw = value as Record<string, unknown>;
    if (!isSubtitleMode(raw.mode) || !isSubtitleBackdrop(raw.backdrop))
        return undefined;
    if (typeof raw.scale !== 'number' || !Number.isFinite(raw.scale) || raw.scale < 80 || raw.scale > 130)
        return undefined;
    if (typeof raw.position !== 'number' || !Number.isFinite(raw.position) || raw.position < 4 || raw.position > 75)
        return undefined;
    return {
        mode: raw.mode,
        backdrop: raw.backdrop,
        scale: raw.scale,
        position: raw.position,
    };
}
export function parseStoredSubtitlePreferences(value: unknown): Partial<SubtitlePreferences> | undefined {
    if (!value || typeof value !== 'object' || Array.isArray(value))
        return undefined;
    const raw = value as Record<string, unknown>;
    const parsed: Partial<SubtitlePreferences> = {};
    let valid = false;
    if (isSubtitleMode(raw.mode)) {
        parsed.mode = raw.mode;
        valid = true;
    }
    if (isSubtitleBackdrop(raw.backdrop)) {
        parsed.backdrop = raw.backdrop;
        valid = true;
    }
    if (typeof raw.scale === 'number' && Number.isFinite(raw.scale)) {
        parsed.scale = Math.min(130, Math.max(80, raw.scale));
        valid = true;
    }
    if (typeof raw.position === 'number' && Number.isFinite(raw.position)) {
        parsed.position = Math.min(75, Math.max(4, raw.position));
        valid = true;
    }
    return valid ? parsed : undefined;
}
export interface SubtitleRequest {
    type: 'translate';
    requestId: string;
    revision: number;
    meta: VideoMeta;
    source: Pick<SubtitleSource, 'trackKey' | 'language'>;
    target: string;
    items: SubtitleCue[];
    previous_lines?: string[];
}
export function isSubtitleRequest(value: unknown): value is SubtitleRequest {
    if (!value || typeof value !== 'object')
        return false;
    const r = value as SubtitleRequest;
    return r.type === 'translate' && typeof r.requestId === 'string' && r.requestId.length <= 100
        && Number.isSafeInteger(r.revision) && !!r.meta && ['youtube', 'bilibili', 'x', 'ted', 'generic'].includes(r.meta.platform)
        && [r.meta.videoKey, r.meta.title, r.meta.channel, r.source?.trackKey, r.source?.language, r.target].every(s => typeof s === 'string' && s.length <= 500)
        && Array.isArray(r.items) && r.items.length > 0 && r.items.length <= SUBTITLE_DIRECT_MAX_CUES
        && new Set(r.items.map(c => c.id)).size === r.items.length
        && r.items.every(c => typeof c.id === 'string' && c.id.length <= 100 && typeof c.text === 'string' && !!c.text.trim() && c.text.length <= 4000
            && Number.isFinite(c.startMs) && Number.isFinite(c.endMs) && c.startMs >= 0 && c.endMs > c.startMs)
        && JSON.stringify(r).length <= 45000;
}
export function sameSubtitleLanguage(source: string, target: string): boolean {
    const canonical = (input: string) => {
        const value = input.toLowerCase().replaceAll('_', '-');
        if (['zh', 'zh-cn', 'zh-hans', 'zh-hans-cn'].includes(value))
            return 'zh-cn';
        if (['zh-tw', 'zh-hant', 'zh-hant-tw'].includes(value))
            return 'zh-tw';
        if (value.startsWith('en-'))
            return 'en';
        return value;
    };
    return !!source && canonical(source) === canonical(target);
}
export function subtitleRouteKey(href: string): string {
    try {
        const url = new URL(href);
        if (url.hostname === 'bilibili.com' || url.hostname.endsWith('.bilibili.com')) {
            const pathname = url.pathname.replace(/\/+$/u, '') || '/';
            const rawP = url.searchParams.get('p') ?? '';
            const p = /^[1-9]\d*$/u.test(rawP) ? rawP : '1';
            const bvid = url.searchParams.get('bvid')?.trim() ?? '';
            return `${url.origin}${pathname}?p=${p}${bvid ? `&bvid=${bvid}` : ''}`;
        }
    }
    catch { /* 回退原地址 */ }
    return href;
}
