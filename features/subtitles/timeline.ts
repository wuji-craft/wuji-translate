import type { SubtitleCue } from '@/shared/subtitles';
export function createTimeline(cues: SubtitleCue[]) {
    const ends: number[] = [];
    let max = 0;
    cues.forEach(c => { max = Math.max(max, c.endMs); ends.push(max); });
    return (at: number) => {
        let lo = 0, hi = cues.length;
        while (lo < hi) {
            const mid = (lo + hi) >>> 1;
            if (cues[mid]!.startMs <= at)
                lo = mid + 1;
            else
                hi = mid;
        }
        const active: SubtitleCue[] = [];
        for (let i = lo - 1; i >= 0 && ends[i]! > at; i--)
            if (cues[i]!.endMs > at)
                active.push(cues[i]!);
        return active.reverse();
    };
}
