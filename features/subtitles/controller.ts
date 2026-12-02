import type { CaptionTrack } from './platform-metadata';
import { createTimeline } from './timeline';
import { reactive } from 'vue';
import { browser } from 'wxt/browser';
import { isSubtitleMode, NORMALIZER_VERSION, parseStoredSubtitlePreferences, sameSubtitleLanguage, SUBTITLE_DEFAULT_POSITION, SUBTITLE_SOURCE_MAX_CHARS, SUBTITLE_BRIDGE, SUBTITLE_PORT, type SubtitleBackdrop, type SubtitleSource, type SubtitleRequest, type SubtitleMode, type SubtitlePreferences } from '@/shared/subtitles';
import { normalizeCues, splitSubtitles } from './normalizer';
import { parseSubtitle } from './parsers';
import { readTextTracks, sourceFromTrack, recalledSource, rememberSource } from './source-cache';
import { createSubtitleScheduler } from './scheduler';
import type { VideoAdapter } from './adapters';
export function createSubtitleController(adapter: VideoAdapter) {
    const state = reactive({ enabled: false, disabled: false, open: false, busy: false, status: 'subtitleReady', mode: 'bilingual' as SubtitleMode, backdrop: 'pill' as SubtitleBackdrop, scale: 100, position: SUBTITLE_DEFAULT_POSITION,
        tracks: [] as CaptionTrack[], catalogSettled: false, selectedTrack: '', target: 'zh-CN', sourceLanguage: '', sourceAutomatic: false, officialTarget: false, original: '', translated: '', cached: 0, context: !!adapter.meta.title, messages: {} as Record<string, {
            message: string;
        }> });
    const sources = new Map<string, SubtitleSource>();
    let selectedTrackKey: string | undefined;
    let poll: ReturnType<typeof setTimeout> | undefined;
    let ready = false;
    let pendingSave = false;
    let targetDirty = false;
    const dirtyPrefs = new Set<keyof SubtitlePreferences>();
    let basePrefs: Required<SubtitlePreferences> = { mode: state.mode, backdrop: state.backdrop, scale: state.scale, position: state.position };
    let source: SubtitleSource | undefined;
    let scheduler: ReturnType<typeof createSubtitleScheduler> | undefined;
    let revision = 0, disposed = false, raf = 0;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    let userNative = false;
    let restore: (() => void) | undefined;
    const translations = new Map<string, string>();
    let timeline = createTimeline([]);
    let targetTimeline: ReturnType<typeof createTimeline> | undefined;
    const modes = new Map<TextTrack, TextTrackMode>();
    let port: ReturnType<typeof browser.runtime.connect> | undefined;
    const cacheKey = adapter.meta.platform + ':' + adapter.meta.videoKey + ':v' + NORMALIZER_VERSION;
    const copy = (key: string) => state.messages[key]?.message ?? '';
    function stopFrames() {
        if (!raf)
            return;
        cancelAnimationFrame(raf);
        raf = 0;
    }
    function renderFrame() {
        const at = adapter.video.currentTime * 1000;
        const cues = timeline(at);
        state.original = cues.map(c => c.text).join('\n');
        state.translated = targetTimeline
            ? targetTimeline(at).map(c => c.text).join('\n')
            : cues.map(c => translations.get(c.id) ?? '').filter(Boolean).join('\n');
    }
    function frame() {
        raf = 0;
        if (disposed || !state.enabled || !source || document.hidden)
            return;
        renderFrame();
        raf = requestAnimationFrame(frame);
    }
    function syncFrames() {
        if (disposed || !state.enabled || !source || document.hidden) {
            stopFrames();
            return;
        }
        renderFrame();
        if (!raf)
            raf = requestAnimationFrame(frame);
    }
    function failAcquire(nextStatus: string) {
        if (!state.enabled || source)
            return;
        stop();
        state.status = nextStatus;
    }
    function scheduleAcquireTimeout() {
        clearTimeout(timeout);
        timeout = undefined;
        if (document.hidden || !state.enabled || source)
            return;
        timeout = setTimeout(() => {
            failAcquire(adapter.meta.platform === 'youtube' && state.tracks.length > 0 ? 'subtitleNoResponse' : 'subtitleUnavailable');
        }, 12000);
    }
    function requestCachedOrAcquire() {
        if (disposed || !state.enabled || source || document.hidden)
            return;
        ensureConnection();
        try {
            port?.postMessage({ type: 'source:get', key: cacheKey, trackKey: selectedTrackKey });
        }
        catch {
            acquire();
        }
    }
    function status(error: string) { state.busy = false; state.status = error === 'rate-limit' ? 'subtitleModelRateLimit' : error === 'auth' || error === 'config' ? 'subtitleAuth' : error === 'budget' ? 'subtitleBudget' : error === 'timeout' ? 'subtitleTimeout' : 'subtitleFailed'; }
    function persistPreferences() {
        if (disposed)
            return;
        const preferences: Required<SubtitlePreferences> = {
            mode: state.mode,
            backdrop: state.backdrop,
            scale: state.scale,
            position: state.position,
        };
        ensureConnection();
        try {
            port!.postMessage({ type: 'prefs:set', preferences });
        }
        catch {
            port = undefined;
            ensureConnection();
            try {
                port!.postMessage({ type: 'prefs:set', preferences });
            }
            catch {
                console.warn('Subtitle preferences save failed');
            }
        }
    }
    function save(changedKey?: keyof SubtitlePreferences) {
        if (changedKey)
            dirtyPrefs.add(changedKey);
        if (state.mode !== basePrefs.mode)
            dirtyPrefs.add('mode');
        if (state.backdrop !== basePrefs.backdrop)
            dirtyPrefs.add('backdrop');
        if (state.scale !== basePrefs.scale)
            dirtyPrefs.add('scale');
        if (state.position !== basePrefs.position)
            dirtyPrefs.add('position');
        basePrefs = { mode: state.mode, backdrop: state.backdrop, scale: state.scale, position: state.position };
        if (!ready) {
            pendingSave = true;
            ensureConnection();
            return;
        }
        persistPreferences();
    }
    function release() {
        if (!userNative)
            window.postMessage({ protocol: SUBTITLE_BRIDGE, type: 'restore', videoKey: adapter.meta.videoKey }, location.origin);
        restore?.();
        restore = undefined;
        for (const [track, mode] of modes)
            if (track.mode === 'hidden')
                track.mode = mode;
        modes.clear();
    }
    function takeOver() {
        if (restore || !state.enabled)
            return;
        const style = document.createElement('style');
        const marker = 'wuji-subtitle-' + Math.random().toString(36).slice(2);
        adapter.container.setAttribute('data-wuji-subtitle-owner', marker);
        const owner = `[data-wuji-subtitle-owner="${marker}"]`;
        const rules = [
            `${owner} video::-webkit-media-text-track-container{visibility:hidden!important;opacity:0!important}`,
            `${owner} video::cue{visibility:hidden!important;opacity:0!important;color:transparent!important;background:transparent!important}`,
        ];
        if (adapter.nativeSelector)
            for (const selector of adapter.nativeSelector.split(',').map(s => s.trim()).filter(Boolean))
                rules.push(`${owner} ${selector}{visibility:hidden!important}`);
        style.textContent = rules.join('\n');
        adapter.container.append(style);
        window.postMessage({ protocol: SUBTITLE_BRIDGE, type: 'watch-native', videoKey: adapter.meta.videoKey }, location.origin);
        restore = () => { style.remove(); adapter.container.removeAttribute('data-wuji-subtitle-owner'); };
    }
    function stop() { state.enabled = false; stopFrames(); state.busy = false; state.status = 'subtitleReady'; state.officialTarget = false; targetTimeline = undefined; revision++; scheduler?.stop(); scheduler = undefined; clearTimeout(timeout); timeout = undefined; clearTimeout(poll); poll = undefined; release(); state.original = ''; state.translated = ''; }
    function startAiTranslate(currentRevision: number) {
        if (!state.enabled || !source || currentRevision !== revision)
            return;
        targetTimeline = undefined;
        state.officialTarget = false;
        state.busy = true;
        state.status = 'subtitleTranslating';
        const base: SubtitleRequest = { type: 'translate', requestId: '', revision: currentRevision, meta: adapter.meta, source: { trackKey: source.trackKey, language: source.language }, target: state.target, items: source.cues };
        scheduler = createSubtitleScheduler(adapter.video, base, splitSubtitles(base, source.complete), (items, cached) => {
            for (const item of items)
                translations.set(item.id, item.translation);
            state.cached += cached;
            state.busy = false;
            state.status = 'subtitleActive';
            syncFrames();
        }, status);
    }
    function translate() {
        scheduler?.stop();
        scheduler = undefined;
        revision++;
        const currentRevision = revision;
        translations.clear();
        targetTimeline = undefined;
        state.officialTarget = false;
        state.cached = 0;
        if (!state.enabled || !source || !ready)
            return;
        takeOver();
        const same = sameSubtitleLanguage(source.language, state.target);
        if (state.mode === 'original-only' || same) {
            state.busy = false;
            state.status = same ? 'subtitleSameLanguage' : 'subtitleActive';
            syncFrames();
            return;
        }
        if (adapter.meta.platform === 'ted') {
            const official = state.tracks.find(t => t.id !== source!.trackKey && sameSubtitleLanguage(t.language, state.target));
            if (official) {
                state.busy = true;
                state.status = 'subtitleAcquiring';
                window.postMessage({ protocol: SUBTITLE_BRIDGE, type: 'acquire-target', videoKey: adapter.meta.videoKey, trackKey: official.id, revision: currentRevision }, location.origin);
                return;
            }
        }
        startAiTranslate(currentRevision);
    }
    function accept(candidate: SubtitleSource, normalized = false) {
        if (disposed || candidate.videoKey !== adapter.meta.videoKey)
            return;
        if (!normalized)
            candidate = { ...candidate, cues: normalizeCues(candidate.cues, candidate.automatic, adapter.meta.platform) };
        if (!candidate.cues.length)
            return;
        const changed = !source || source.trackKey !== candidate.trackKey || JSON.stringify(source.cues) !== JSON.stringify(candidate.cues);
        if (!changed)
            return;
        sources.set(candidate.trackKey, candidate);
        if (!state.tracks.some(t => t.id === candidate.trackKey))
            state.tracks.push({ id: candidate.trackKey, language: candidate.language, label: candidate.language, automatic: candidate.automatic });
        if (selectedTrackKey && selectedTrackKey !== candidate.trackKey)
            return;
        source = candidate;
        state.selectedTrack = candidate.trackKey;
        timeline = createTimeline(candidate.cues);
        state.sourceLanguage = candidate.language;
        state.sourceAutomatic = candidate.automatic;
        rememberSource(cacheKey, candidate);
        try {
            port?.postMessage({ type: 'source:put', key: cacheKey, source: candidate });
        }
        catch { /* 可退回内存缓存 */ }
        if (state.enabled)
            readTextTracks(adapter.video).forEach(track => {
                if (track.mode === 'showing' && !modes.has(track)) {
                    modes.set(track, track.mode);
                    track.mode = 'hidden';
                }
            });
        clearTimeout(timeout);
        timeout = undefined;
        syncFrames();
        if (changed && state.enabled)
            translate();
    }
    function readTracks() {
        if (!state.enabled || document.hidden)
            return;
        if (source?.complete && ['youtube', 'bilibili', 'ted'].includes(adapter.meta.platform))
            return;
        const tracks = readTextTracks(adapter.video);
        for (const t of tracks) {
            const id = t.id || t.language + ':' + t.label;
            if (!state.tracks.some(c => c.id === id))
                state.tracks.push({ id, language: t.language, label: t.label || t.language, automatic: false });
        }
        const track = selectedTrackKey ? tracks.find(t => (t.id || t.language + ':' + t.label) === selectedTrackKey) : tracks.find(t => t.mode === 'showing') ?? tracks[0];
        if (!track)
            return;
        if (source && modes.has(track) && track.mode === 'showing') {
            userNative = true;
            stop();
            return;
        }
        if (!modes.has(track))
            modes.set(track, track.mode);
        track.mode = 'hidden';
        const found = sourceFromTrack(adapter.meta.videoKey, track);
        if (found)
            accept(found);
    }
    function enable() {
        if (disposed || state.disabled)
            return;
        ensureConnection();
        userNative = false;
        state.enabled = true;
        state.busy = true;
        state.status = 'subtitleAcquiring';
        if (source) {
            syncFrames();
            translate();
            return;
        }
        readTracks();
        if (!source)
            requestCachedOrAcquire();
        scheduleAcquireTimeout();
    }
    function bridge(event: MessageEvent) {
        const d = event.data;
        if (event.source !== window || event.origin !== location.origin || d?.protocol !== SUBTITLE_BRIDGE || d.videoKey !== adapter.meta.videoKey)
            return;
        if (d.type === 'native-changed' && state.enabled && source) {
            userNative = true;
            stop();
            return;
        }
        if (d.type === 'catalog' && Array.isArray(d.tracks)) {
            state.catalogSettled = true;
            for (const track of d.tracks.slice(0, 100))
                if (typeof track.id === 'string' && !state.tracks.some(t => t.id === track.id))
                    state.tracks.push({ id: track.id, language: String(track.language ?? ''), label: String(track.label ?? track.language ?? ''), automatic: !!track.automatic });
            return;
        }
        if (d.type === 'target-source' && typeof d.text === 'string' && d.platform === 'ted') {
            if (!state.enabled || !source || d.revision !== revision)
                return;
            let cues: ReturnType<typeof parseSubtitle> = [];
            if (d.text.length <= SUBTITLE_SOURCE_MAX_CHARS)
                try {
                    cues = normalizeCues(parseSubtitle(d.text, d.platform), false);
                }
                catch { /* 解析失败回退 AI */ }
            if (cues.length > 0) {
                targetTimeline = createTimeline(cues);
                state.officialTarget = true;
                state.busy = false;
                state.status = 'subtitleActive';
                syncFrames();
            }
            else {
                startAiTranslate(revision);
            }
            return;
        }
        if (d.type === 'target-error') {
            if (state.enabled && source && d.revision === revision)
                startAiTranslate(revision);
            return;
        }
        if (d.type === 'source' && typeof d.text === 'string' && ['youtube', 'bilibili', 'x', 'ted', 'generic'].includes(d.platform)) {
            const trackKey = typeof d.trackKey === 'string' ? d.trackKey : '';
            const matches = !!trackKey && trackKey.length <= 500 && (!selectedTrackKey || selectedTrackKey === trackKey);
            if (!matches)
                return;
            const tooLarge = d.text.length > SUBTITLE_SOURCE_MAX_CHARS;
            let parsed: ReturnType<typeof parseSubtitle> = [];
            let cues: ReturnType<typeof parseSubtitle> = [];
            if (!tooLarge)
                try {
                    parsed = parseSubtitle(d.text, d.platform);
                    cues = normalizeCues(parsed, !!d.automatic, d.platform);
                }
                catch { /* 反馈无效字幕 */ }
            const emptyAfterFilter = !tooLarge && parsed.length > 0 && cues.length === 0;
            const valid = !tooLarge && cues.length > 0;
            window.postMessage({ protocol: SUBTITLE_BRIDGE, type: 'source-result', videoKey: d.videoKey, trackKey, attemptId: d.attemptId, valid, reason: tooLarge ? 'too-large' : valid ? undefined : emptyAfterFilter ? 'empty' : 'parse' }, location.origin);
            if (!valid) {
                failAcquire(tooLarge ? 'subtitleSourceTooLarge' : emptyAfterFilter ? 'subtitleSourceEmpty' : 'subtitleParseFailed');
                return;
            }
            accept({ videoKey: d.videoKey, trackKey, language: String(d.language ?? '').slice(0, 50), automatic: !!d.automatic, complete: d.platform !== 'x', cues }, true);
        }
        else if (state.enabled) {
            if (d.type === 'rate-limit') {
                failAcquire('subtitleSourceRateLimit');
            }
            else if (d.type === 'source-error') {
                failAcquire(({ 'no-track': 'subtitleNoTrack', 'no-response': 'subtitleNoResponse', request: 'subtitleSourceRequestFailed', empty: 'subtitleSourceEmpty', parse: 'subtitleParseFailed', 'too-large': 'subtitleSourceTooLarge' } as Record<string, string>)[d.reason] ?? 'subtitleAcquireFailed');
            }
            else if (d.type === 'unavailable') {
                failAcquire('subtitleUnavailable');
            }
        }
    }
    function receive(event: any) {
        if (disposed)
            return;
        if (event.type === 'ready') {
            state.disabled = false;
            state.messages = event.settings.messages;
            if (!targetDirty)
                state.target = event.settings.languages.target;
            if (!ready) {
                const p = parseStoredSubtitlePreferences(event.preferences);
                if (!dirtyPrefs.has('mode')) {
                    if (p?.mode)
                        state.mode = p.mode;
                    else if (isSubtitleMode(event.settings.displayMode))
                        state.mode = event.settings.displayMode;
                }
                if (!dirtyPrefs.has('backdrop') && p?.backdrop)
                    state.backdrop = p.backdrop;
                if (!dirtyPrefs.has('scale') && p?.scale !== undefined)
                    state.scale = p.scale;
                if (!dirtyPrefs.has('position') && p?.position !== undefined)
                    state.position = p.position;
                basePrefs = { mode: state.mode, backdrop: state.backdrop, scale: state.scale, position: state.position };
                ready = true;
                dirtyPrefs.clear();
                if (pendingSave) {
                    pendingSave = false;
                    persistPreferences();
                }
                if (state.enabled && source)
                    translate();
            }
        }
        if (event.type === 'prefs:saved' && event.ok === false) {
            console.warn('Subtitle preferences save failed');
        }
        if (event.type === 'settings-invalidated') {
            targetDirty = false;
            stop();
            ensureConnection();
            try {
                port?.postMessage({ type: 'init' });
            }
            catch { /* 等待页面刷新 */ }
        }
        if (event.type === 'disabled') {
            stop();
            state.disabled = true;
            state.status = 'subtitleDisabled';
        }
        if (event.type === 'source:lease' && event.key === cacheKey && state.enabled) {
            if (document.hidden || source)
                return;
            if (event.granted) {
                window.postMessage({ protocol: SUBTITLE_BRIDGE, type: 'acquire', videoKey: adapter.meta.videoKey, trackKey: selectedTrackKey }, location.origin);
            }
            else {
                clearTimeout(poll);
                poll = setTimeout(() => {
                    poll = undefined;
                    requestCachedOrAcquire();
                }, 700);
            }
        }
        if (event.type === 'source' && event.key === cacheKey) {
            if (Array.isArray(event.sources))
                for (const found of event.sources) {
                    sources.set(found.trackKey, found);
                    if (!state.tracks.some(t => t.id === found.trackKey))
                        state.tracks.push({ id: found.trackKey, language: found.language, label: found.language, automatic: found.automatic });
                }
            if (event.source && Array.isArray(event.source.cues))
                accept(event.source);
            else if (state.enabled && !source && !document.hidden)
                acquire();
        }
    }
    function acquire() {
        if (!state.enabled || source || document.hidden)
            return;
        ensureConnection();
        port?.postMessage({ type: 'source:claim', key: cacheKey, trackKey: selectedTrackKey });
    }
    function ensureConnection() {
        if (port || disposed)
            return;
        const connection = browser.runtime.connect({ name: SUBTITLE_PORT });
        port = connection;
        connection.onMessage.addListener(receive);
        connection.onDisconnect.addListener(() => {
            if (port === connection)
                port = undefined;
        });
        connection.postMessage({ type: 'init' });
        connection.postMessage({ type: 'source:get', key: cacheKey });
    }
    const remembered = recalledSource(cacheKey);
    if (remembered)
        accept(remembered);
    ensureConnection();
    window.addEventListener('message', bridge);
    adapter.video.textTracks.addEventListener('addtrack', readTracks);
    const interval = setInterval(readTracks, 1000);
    const visibility = () => {
        if (document.hidden) {
            stopFrames();
            clearTimeout(poll);
            poll = undefined;
            clearTimeout(timeout);
            timeout = undefined;
            return;
        }
        if (!state.enabled)
            return;
        readTracks();
        if (source)
            syncFrames();
        else if (state.busy) {
            requestCachedOrAcquire();
            scheduleAcquireTimeout();
        }
    };
    document.addEventListener('visibilitychange', visibility);
    const native = (event: Event) => {
        if (event.isTrusted && state.enabled && source) {
            userNative = true;
            stop();
            state.open = false;
        }
    };
    adapter.cc?.addEventListener('click', native, true);
    const ccObserver = new MutationObserver(() => {
        if (state.enabled && source && adapter.cc?.getAttribute('aria-pressed') === 'false')
            native({ isTrusted: true } as Event);
    });
    if (adapter.cc)
        ccObserver.observe(adapter.cc, { attributes: true, attributeFilter: ['aria-pressed'] });
    const trackChange = () => {
        if (state.enabled && source && [...modes.keys()].some(t => t.mode === 'showing')) {
            userNative = true;
            stop();
        }
    };
    adapter.video.textTracks.addEventListener('change', trackChange);
    const keyboard = (event: KeyboardEvent) => {
        if (event.isTrusted && !event.defaultPrevented && !(event.target instanceof HTMLElement && event.target.isContentEditable) && event.key.toLowerCase() === 'c' && adapter.meta.platform === 'youtube' && !(event.target instanceof HTMLInputElement) && !(event.target instanceof HTMLTextAreaElement))
            native(event);
    };
    document.addEventListener('keydown', keyboard);
    return { state, copy, enable, stop, click(event: Event) {
            if (!event.isTrusted)
                return;
            if (!state.enabled) {
                enable();
            }
            else
                state.open = !state.open;
        },
        track(id: string) {
            scheduler?.stop();
            scheduler = undefined;
            revision++;
            selectedTrackKey = id;
            state.selectedTrack = id;
            source = undefined;
            targetTimeline = undefined;
            state.officialTarget = false;
            state.original = '';
            state.translated = '';
            stopFrames();
            translations.clear();
            const cached = sources.get(id);
            if (cached)
                accept(cached);
            else if (state.enabled) {
                state.busy = true;
                state.status = 'subtitleAcquiring';
                readTracks();
                if (!source)
                    requestCachedOrAcquire();
                scheduleAcquireTimeout();
            }
        },
        mode(mode: SubtitleMode) { state.mode = mode; save('mode'); translate(); }, backdrop(backdrop: SubtitleBackdrop) { state.backdrop = backdrop; save('backdrop'); }, target(target: string) { targetDirty = true; state.target = target; translate(); },
        save, dispose() { disposed = true; document.removeEventListener('visibilitychange', visibility); ccObserver.disconnect(); adapter.video.textTracks.removeEventListener('change', trackChange); stop(); stopFrames(); clearInterval(interval); clearTimeout(poll); port?.disconnect(); window.removeEventListener('message', bridge); adapter.video.textTracks.removeEventListener('addtrack', readTracks); adapter.cc?.removeEventListener('click', native, true); document.removeEventListener('keydown', keyboard); } };
}
