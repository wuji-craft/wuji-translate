import type { SubtitleSource } from '@/shared/subtitles';
const memory = new Map<string, {source:SubtitleSource;at:number}>();
export function rememberSource(key: string, source: SubtitleSource) {
    key+=':track:'+source.trackKey;
    memory.delete(key);
    memory.set(key, {source,at:Date.now()});
    while (memory.size > 6)
        memory.delete(memory.keys().next().value!);
}
export function recalledSource(key: string) { return [...memory].filter(([k,v])=>k.startsWith(key+':track:')&&Date.now()-v.at<30*60*1000).map(([,v])=>v.source).sort((a,b)=>Number(a.automatic)-Number(b.automatic))[0]; }
export function readTextTracks(video: HTMLVideoElement) {
    return [...video.textTracks].filter(t => t.kind === 'captions' || t.kind === 'subtitles');
}
export function sourceFromTrack(videoKey: string, track: TextTrack): SubtitleSource | undefined {
    if (!track.cues?.length)
        return;
    return { videoKey, trackKey: track.id || track.language + ':' + track.label, language: track.language, automatic: false, complete: false,
        cues: [...track.cues].map((c, i) => ({ id: String(i), startMs: c.startTime * 1000, endMs: c.endTime * 1000, text: (c as VTTCue).text ?? '' })) };
}
