export interface CaptionTrack {
    id: string;
    language: string;
    label: string;
    automatic: boolean;
    url?: string;
}
export function captionTracks(value: unknown): CaptionTrack[] {
    if (!value || typeof value !== 'object')
        return [];
    const v = value as Record<string, any>;
    const list = v.subtitle?.subtitles ?? v.captions ?? v.asset?.captions ?? v.captionTracks ?? (Array.isArray(v.subtitles) ? v.subtitles : undefined);
    const result: CaptionTrack[] = [];
    if (Array.isArray(list))
        for (const t of list) {
            const url = t.subtitle_url ?? t.url ?? t.src ?? t.baseUrl ?? t.webvtt;
            if (typeof url !== 'string')
                continue;
            result.push({ id: String(t.id_str ?? t.id ?? t.vssId ?? t.code ?? ('track:' + result.length)), language: String(t.lan ?? t.languageCode ?? t.locale_id ?? t.language ?? t.code ?? ''), label: String(t.lan_doc ?? t.title ?? t.label ?? t.name?.simpleText ?? (typeof t.name === 'string' ? t.name : '')), automatic: !!t.ai_type || t.kind === 'asr' || t.is_generated === true, url });
        }
    const urls = v.subtitleUrls ?? v.subtitles;
    if (urls && typeof urls === 'object' && !Array.isArray(urls))
        for (const [language, url] of Object.entries(urls))
            if (typeof url === 'string')
                result.push({ id: language, language, label: language, automatic: false, url });
    return result;
}
export function findCaptionMetadata(value: unknown): {
    owner: string;
    tracks: CaptionTrack[];
}[] {
    const result: {
        owner: string;
        tracks: CaptionTrack[];
    }[] = [];
    let budget = 3000;
    function visit(v: any, depth: number, tweetId = '') {
        if (!v || typeof v !== 'object' || depth > 10 || --budget < 0)
            return;
        if (v.rest_id && v.legacy)
            tweetId = String(v.rest_id);
        if (v.id_str && v.extended_entities)
            tweetId = String(v.id_str);
        const media = v.legacy?.extended_entities?.media ?? v.extended_entities?.media;
        if (tweetId && Array.isArray(media))
            media.forEach((m: any, i: number) => { const found = findCaptionMetadata(m).flatMap(entry => entry.tracks); if (found.length)
                result.push({ owner: `tweet:${tweetId}:${i}`, tracks: found }); });
        const tracks = captionTracks(v);
        if (tracks.length)
            result.push({ owner: String(v.id_str ?? v.media_key ?? v.id ?? v.cid ?? ''), tracks });
        if (v.video_info?.variants) {
            const tracks = v.video_info.variants.filter((t: any) => typeof t.url === 'string' && (/vtt|subrip/i.test(t.content_type ?? '') || /\.(?:vtt|srt)(?:\?|$)/i.test(t.url)))
                .map((t: any, i: number) => ({ id: 'vtt:' + i, url: t.url, language: t.language ?? '', label: t.language ?? '', automatic: false }));
            if (tracks.length)
                result.push({ owner: String(v.id_str ?? v.media_key ?? ''), tracks });
        }
        for (const child of Object.values(v))
            visit(child, depth + 1, tweetId);
    }
    visit(value, 0);
    return result;
}
