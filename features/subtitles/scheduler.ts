import { browser } from 'wxt/browser';
import { SUBTITLE_PORT, type SubtitleRequest, type SubtitleCue } from '@/shared/subtitles';
export function createSubtitleScheduler(video: HTMLVideoElement, base: SubtitleRequest, chunks: SubtitleCue[][], accept: (items: {
    id: string;
    translation: string;
}[], cached: number) => void, fail: (error: string) => void) {
    const done = new Set<number>();
    const failed = new Set<number>();
    let running: {
        index: number;
        port: ReturnType<typeof browser.runtime.connect>;
    } | undefined;
    let stopped = false;
    let sequence = 0;let urgent=true;const delivered=new Set<string>();
    function cancel() { if (!running)
        return; const port = running.port; running = undefined; port.disconnect(); }
    function currentChunkIndex(time = video.currentTime * 1000) {
        return chunks.findIndex(c => c.at(-1)!.endMs >= time);
    }
    function pump(force = false) {
        if (stopped || (!force && video.paused) || document.hidden)
            return;
        const time = video.currentTime * 1000;
        let index = currentChunkIndex(time);
        if (index < 0)
            return;
        if (done.has(index)) {
            const remaining = (chunks[index]!.at(-1)!.endMs - time) / Math.max(.25, video.playbackRate);
            if (remaining > 20000)
                return;
            index++;
        }
        if (index >= chunks.length || done.has(index) || failed.has(index))
            return;
        if (running) {
            if (running.index !== index)
                cancel();
            else
                return;
        }
        const port = browser.runtime.connect({ name: SUBTITLE_PORT });
        const job = { index, port };
        running = job;
        let items=chunks[index]!.filter(c=>!delivered.has(c.id)&&c.endMs>=time);
        if(!items.length){done.add(index);running=undefined;port.disconnect();return;}
        if(urgent && chunks.length>1){items=items.slice(0,8);urgent=false;}
        const request = { ...base, requestId: `${base.revision}:${++sequence}`, items };
        const heartbeat = setInterval(() => { try {
            port.postMessage({ type: 'keepalive' });
        }
        catch { /* 等待断连处理 */ } }, 20000);
        const timer = setTimeout(() => { if (running === job) {
            failed.add(index);
            fail('timeout');
            cancel();
        } }, 31000);
        port.onDisconnect.addListener(() => { clearInterval(heartbeat); clearTimeout(timer); if (running === job) {
            running = undefined;
            failed.add(index);
            fail('network');
        } });
        port.onMessage.addListener(event => {
            if (running !== job || event.requestId !== request.requestId || event.revision !== base.revision)
                return;
            running = undefined;
            clearInterval(heartbeat);
            clearTimeout(timer);
            port.disconnect();
            if (event.type === 'disabled') {
                fail('disabled');
                return;
            }
            if (event.type === 'completed') {
                for(const item of event.result.items)delivered.add(item.id);
                if(chunks[index]!.every(c=>delivered.has(c.id)||c.endMs<video.currentTime*1000))done.add(index);
                accept(event.result.items, event.result.cached);
                if (event.result.missingIds.length)
                    fail('invalid-response');
                pump();
            }
            else {
                failed.add(index);
                fail(event.error);
            }
        });
        port.postMessage(request);
    }
    const tick = () => pump();
    const seek = () => { cancel();done.clear();urgent=true; pump(true); };
    video.addEventListener('timeupdate', tick);
    video.addEventListener('play', tick);
    video.addEventListener('seeked', seek);
    // 暂停仅取消非当前块预取
    const pause = () => {
        if (!running)
            return;
        const index = currentChunkIndex();
        if (index < 0 || running.index !== index)
            cancel();
    };
    const visibility = () => { if (document.hidden)
        cancel();
    else
        pump(); };
    video.addEventListener('pause', pause);
    document.addEventListener('visibilitychange', visibility);
    pump(true);
    return { stop() { stopped = true; cancel(); document.removeEventListener('visibilitychange', visibility); video.removeEventListener('timeupdate', tick); video.removeEventListener('play', tick); video.removeEventListener('seeked', seek); video.removeEventListener('pause', pause); } };
}
