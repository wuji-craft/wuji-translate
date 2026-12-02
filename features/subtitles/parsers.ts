import type { SubtitleCue } from '@/shared/subtitles';
function cue(start: number, end: number, text: string, id: number): SubtitleCue {
    return { id: String(id), startMs: Math.round(start), endMs: Math.round(end), text };
}
export function parseBilibili(value: unknown): SubtitleCue[] {
    const body = (value as {
        body?: {
            from: number;
            to: number;
            content: string;
        }[];
    })?.body;
    return Array.isArray(body) ? body.map((c, i) => cue(c.from * 1000, c.to * 1000, c.content, i)) : [];
}
export function parseJson3(value: unknown): SubtitleCue[] {
    const events = (value as {
        events?: {
            tStartMs?: number;
            dDurationMs?: number;
            wWinId?: number;
            aAppend?: number;
            segs?: {
                utf8: string;
                tOffsetMs?: number;
            }[];
        }[];
    })?.events;
    if (!Array.isArray(events))
        return [];
    const result: SubtitleCue[] = [];
    const windows = new Map<number, SubtitleCue>();
    for (const e of events) {
        if (!e.segs || !Number.isFinite(e.tStartMs))
            continue;
        const text = e.segs.map(s => s.utf8 ?? '').join('');
        if (!text.trim()) {
            // 空事件结束当前窗口
            if (e.wWinId !== undefined && Number.isFinite(e.tStartMs)) {
                const previous = windows.get(e.wWinId);
                if (previous)
                    previous.endMs = Math.min(previous.endMs, e.tStartMs!);
                windows.delete(e.wWinId);
            }
            continue;
        }
        const start = e.tStartMs!;
        const previous = e.wWinId === undefined ? result.at(-1) : windows.get(e.wWinId);
        if (e.aAppend && previous && start >= previous.startMs && start <= previous.endMs + 100
            && start + (e.dDurationMs ?? 2000) - previous.startMs <= 6500
            && previous.text.length + text.length <= 160 && !/[.!?。！？]\s*$/u.test(previous.text) && !text.startsWith('\n')) {
            previous.text += text;
            previous.endMs = Math.max(previous.endMs, start + (e.dDurationMs ?? 2000));
        }
        else {
            const next = { ...cue(start, start + (e.dDurationMs ?? 2000), text, result.length), windowId: e.wWinId, replacesPrevious: !!previous };
            // 同窗口滚动快照只补新增词
            if (previous && e.wWinId !== undefined && start >= previous.startMs && start < previous.endMs) {
                const before = previous.text.trim().split(/\s+/u), after = text.trim().split(/\s+/u);
                let overlap = Math.min(before.length, after.length);
                while (overlap > 0 && before.slice(-overlap).join(' ') !== after.slice(0, overlap).join(' '))
                    overlap--;
                if (overlap >= 2) {
                    next.text = after.slice(overlap).join(' ');
                    previous.endMs = Math.min(previous.endMs, start);
                }
            }
            // 替换事件结束旧条目
            if (previous && start >= previous.startMs)
                previous.endMs = Math.min(previous.endMs, start);
            if (next.text.trim()) {
                result.push(next);
                if (e.wWinId !== undefined)
                    windows.set(e.wWinId, next);
            }
        }
    }
    return result;
}
function timestamp(text: string) {
    const parts = text.replace(',', '.').split(':').map(Number);
    return parts.reduce((sum, n) => sum * 60 + n, 0) * 1000;
}
export function parseVtt(text: string): SubtitleCue[] {
    return text.replace(/^\uFEFF/u, '').replace(/\r/g, '').split(/\n\s*\n/u).flatMap(block => {
        const lines = block.split('\n');
        const index = lines.findIndex(line => line.includes('-->'));
        if (index < 0)
            return [];
        const match = /([\d:. ,]+)\s+-->\s+([\d:.,]+)/u.exec(lines[index]!);
        if (!match)
            return [];
        const raw = lines.slice(index + 1).join('\n');
        const node = new DOMParser().parseFromString(raw.replace(/<\d[^>]*>/g, ''), 'text/html');
        return [cue(timestamp(match[1]!.trim()), timestamp(match[2]!), node.body.textContent ?? '', 0)];
    }).map((c, i) => ({ ...c, id: String(i) }));
}
export function parseSrv3(text: string): SubtitleCue[] {
    const doc = new DOMParser().parseFromString(text, 'text/xml');
    return [...doc.querySelectorAll('p, text')].map((p, i) => {
        const seconds = p.hasAttribute('start');
        const start = Number(p.getAttribute(seconds ? 'start' : 't')) * (seconds ? 1000 : 1);
        const duration = Number(p.getAttribute(seconds ? 'dur' : 'd')) * (seconds ? 1000 : 1);
        return cue(start, start + duration, p.textContent ?? '', i);
    });
}
export function parseSubtitle(text: string, platform: string): SubtitleCue[] {
    try {
        const json = JSON.parse(text);
        return platform === 'bilibili' ? parseBilibili(json) : parseJson3(json);
    }
    catch {
        return /^\s*</u.test(text) ? parseSrv3(text) : parseVtt(text);
    }
}
