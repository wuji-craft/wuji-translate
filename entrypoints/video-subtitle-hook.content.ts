import { captionTracks, findCaptionMetadata, type CaptionTrack } from '@/features/subtitles/platform-metadata';
import { SUBTITLE_BRIDGE, SUBTITLE_SOURCE_MAX_CHARS, subtitleRouteKey } from '@/shared/subtitles';
export default defineContentScript({
    matches: ['*://*.youtube.com/*', '*://*.bilibili.com/*', '*://x.com/*', '*://twitter.com/*', '*://*.udemy.com/*', '*://*.coursera.org/*', '*://*.ted.com/*'],
    allFrames: true, world: 'MAIN', runAt: 'document_start',
    main() {
        const isTed = () => /(?:^|\.)ted\.com$/u.test(location.hostname);
        const currentRoute = () => subtitleRouteKey(location.href);
        const isBilibiliSubtitleUrl = (url: URL) => url.hostname === 'aisubtitle.hdslb.com'
            || (url.hostname.endsWith('.hdslb.com') && /\/bfs\/(?:ai_)?subtitle\//u.test(url.pathname));
        const catalogs = new Map<string, CaptionTrack[]>();
        const targetRecords = new Map<string, {
            language: string;
            text: string;
        }>();
        const fetchedTedMeta = new Map<string, Promise<CaptionTrack[] | undefined>>();
        const TED_META_MAX_ATTEMPTS = 3;
        const tedMetaAttempts = new Map<string, number>();
        function setTedAttempts(owner: string, count: number) {
            tedMetaAttempts.delete(owner);
            tedMetaAttempts.set(owner, count);
            while (tedMetaAttempts.size > 20)
                tedMetaAttempts.delete(tedMetaAttempts.keys().next().value!);
        }
        const assets = new Map<string, {
            owner: string;
            track: CaptionTrack;
        }>();
        let monitoring = false, nativeSignature = '', monitorAfter = 0;
        function signature() {
            const p = player();
            try {
                return JSON.stringify([p?.getOption?.('captions', 'track'), document.querySelector('.ytp-subtitles-button, .bpx-player-ctrl-subtitle')?.getAttribute('aria-pressed')]);
            }
            catch {
                return '';
            }
        }
        function catalog(owner: string, tracks: CaptionTrack[]) {
            catalogs.set(owner, tracks);
            while (catalogs.size > 6)
                catalogs.delete(catalogs.keys().next().value!);
            for (const track of tracks)
                if (track.url) {
                    try {
                        assets.set(new URL(track.url, location.href).href, { owner, track });
                    }
                    catch { /* 跳过无效地址 */ }
                }
            while (assets.size > 80)
                assets.delete(assets.keys().next().value!);
            post({ type: 'catalog', videoKey: owner, tracks: tracks.map(({ url, ...track }) => track) });
        }
        const records = new Map<string, unknown>();
        let bili: {
            route: string;
            videoKey: string;
            tracks: {
                subtitle_url: string;
                lan: string;
                id: number;
                ai_type?: number;
            }[];
        } | undefined;
        const validated = new Set<string>();
        let pending: {
            key: string;
            trackKey?: string;
            token: number;
            error?: string;
        } | undefined;
        function finish(error?: string) {
            const current = pending;
            pending = undefined;
            generation++;
            clearTimeout(acquisition);
            lastRequest = '';
            if (error && current)
                post({ type: 'source-error', videoKey: current.key, reason: error });
        }
        function responseProblem(owner: string, reason: string) {
            if (pending?.key === owner)
                pending.error = reason;
        }
        let lastRequest = '';
        let cooldown = 0;
        let acquisition: ReturnType<typeof setTimeout> | undefined;
        let generation = 0;
        let saved: {
            key: string;
            track: unknown;
            enabled: boolean;
        } | undefined;
        const post = (data: unknown) => window.postMessage({ protocol: SUBTITLE_BRIDGE, ...data as object }, location.origin);
        type YouTubePlayer = {
            getVideoData?: () => {
                video_id?: string;
                title?: string;
                author?: string;
            };
            getPlayerResponse?: () => any;
            getOption?: (a: string, b: string) => any;
            setOption?: (a: string, b: string, c: unknown) => void;
            loadModule?: (s: string) => void;
            unloadModule?: (s: string) => void;
        };
        const player = (videoKey?: string) => {
            const list = [...document.querySelectorAll('#shorts-player, #movie_player')] as unknown as YouTubePlayer[];
            if (videoKey) return list.find(item => item.getVideoData?.().video_id === videoKey);
            return list.find(item => item.getVideoData?.().video_id) ?? list[0];
        };
        const mediaKey = (url: string) => /\/(?:ext_tw_video|amplify_video)\/(\d+)/u.exec(url)?.[1];
        function record(url: URL, status: number, text: string) {
            const known = assets.get(url.href);
            if (known && status === 429) {
                cooldown = Date.now() + 60000;
                finish();
                post({ type: 'rate-limit', videoKey: known.owner });
                return;
            }
            if (known && status === 200 && text.length > SUBTITLE_SOURCE_MAX_CHARS) {
                if (pending?.key === known.owner)
                    finish('too-large');
                else
                    post({ type: 'source-error', videoKey: known.owner, reason: 'too-large' });
                return;
            }
            if (known && status === 200 && text.trim() && text.length <= SUBTITLE_SOURCE_MAX_CHARS && !url.searchParams.has('tlang')) {
                const data = { type: 'source', videoKey: known.owner, trackKey: known.track.id, language: known.track.language, automatic: known.track.automatic, platform: location.hostname.endsWith('bilibili.com') ? 'bilibili' : location.hostname === 'x.com' || location.hostname === 'twitter.com' ? 'x' : isTed() ? 'ted' : 'generic', text };
                records.set(known.owner + ':' + known.track.id, data);
                post({ ...data, attemptId: pending?.key === data.videoKey ? pending.token : undefined });
                return;
            }
            const yt = url.hostname.endsWith('youtube.com') && url.pathname === '/api/timedtext';
            const bl = isBilibiliSubtitleUrl(url);
            const x = url.hostname === 'video.twimg.com' && /\.vtt$/u.test(url.pathname);
            if (yt && url.searchParams.has('tlang'))
                return;
            if (!yt && !bl && !x)
                return;
            const owner = yt ? url.searchParams.get('v') : bl ? bili?.videoKey : mediaKey(url.href);
            if (!owner)
                return;
            if (status === 429) {
                finish();
                cooldown = Date.now() + 60000;
                post({ type: 'rate-limit', videoKey: owner });
                return;
            }
            if (status !== 200) {
                responseProblem(owner, 'request');
                return;
            }
            if (!text.trim()) {
                responseProblem(owner, 'empty');
                return;
            }
            if (text.length > SUBTITLE_SOURCE_MAX_CHARS) {
                if (pending?.key === owner)
                    finish('too-large');
                else
                    post({ type: 'source-error', videoKey: owner, reason: 'too-large' });
                return;
            }
            const data = { type: 'source', videoKey: owner, trackKey: yt ? `${url.searchParams.get('lang')}:${url.searchParams.get('kind') || 'manual'}` : bl ? url.pathname : owner,
                language: yt ? url.searchParams.get('lang') ?? '' : bl ? bili?.tracks.find(t => t.subtitle_url.includes(url.pathname))?.lan ?? '' : '',
                automatic: yt ? url.searchParams.get('kind') === 'asr' : bl ? !!bili?.tracks.find(t => t.subtitle_url.includes(url.pathname))?.ai_type : false,
                platform: yt ? 'youtube' : bl ? 'bilibili' : 'x', text };
            records.set(owner, data);
            records.set(owner + ':' + data.trackKey, data);
            while (records.size > 4)
                records.delete(records.keys().next().value!);
            post({ ...data, attemptId: pending?.key === data.videoKey ? pending.token : undefined });
        }
        function inspect(url: URL, status: number, text: string, route = currentRoute()) {
            const isBiliMeta = /(?:\/x\/player\/(?:wbi\/)?v2|\/pgc\/player\/web\/v2)/u.test(url.pathname);
            if (isBiliMeta && status === 200) {
                try {
                    const reqBvid = url.searchParams.get('bvid');
                    const pageBvid = location.pathname.match(/\/video\/(BV[\da-zA-Z]+)/u)?.[1];
                    if (reqBvid && pageBvid && reqBvid !== pageBvid)
                        return;
                    const payload = JSON.parse(text);
                    const d = payload.data ?? payload.result;
                    const cid = url.searchParams.get('cid') ?? (d?.cid ? String(d.cid) : bili?.videoKey);
                    if (cid && Array.isArray(d?.subtitle?.subtitles)) {
                        bili = { route: currentRoute(), videoKey: cid, tracks: d.subtitle.subtitles };
                        post({ type: 'metadata', videoKey: cid });
                        catalog(cid, captionTracks(d));
                    }
                }
                catch { /* 忽略非字幕响应 */ }
                return;
            }
            if (route !== currentRoute())
                return;
            {
                if (status === 200 && text.length < 2000000 && isTed() && /\/metadata\.json$/u.test(url.pathname)) {
                    try {
                        const tracks = captionTracks(JSON.parse(text));
                        if (tracks.length)
                            catalog(location.pathname, tracks);
                    }
                    catch { /* 非字幕元数据 */ }
                }
                else if (status === 200 && text.length < 2000000 && /graphql|api-2.0|api\/onDemand/u.test(url.pathname)) {
                    try {
                        for (const info of findCaptionMetadata(JSON.parse(text))) {
                            const owner = location.hostname === 'x.com' || location.hostname === 'twitter.com' ? info.owner.replace(/^\d+_/, '') : location.pathname;
                            if (owner)
                                catalog(owner, info.tracks);
                        }
                    }
                    catch { /* 非字幕元数据 */ }
                }
                record(url, status, text);
            }
        }
        const interested = (url: URL) => assets.has(url.href) || (isTed() && /\/metadata\.json$/u.test(url.pathname)) || /graphql|api-2.0|api\/onDemand/u.test(url.pathname) || (url.hostname.endsWith('youtube.com') && url.pathname === '/api/timedtext')
            || (url.hostname.endsWith('bilibili.com') && /(?:\/x\/player\/(?:wbi\/)?v2|\/pgc\/player\/web\/v2)/u.test(url.pathname))
            || isBilibiliSubtitleUrl(url)
            || (url.hostname === 'video.twimg.com' && /\.vtt$/u.test(url.pathname));
        const original = window.fetch;
        window.fetch = function (...args) {
            const result = Reflect.apply(original, this, args);
            try {
                const input = args[0];
                const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, location.href);
                const route = currentRoute();
                if (interested(url))
                    void result.then(async (r) => { const text = await r.clone().text(); inspect(url, r.status, text, route); }).catch(() => {
                        if (route === currentRoute() && url.pathname === '/api/timedtext') {
                            const owner = url.searchParams.get('v');
                            if (owner)
                                responseProblem(owner, 'request');
                        }
                    });
            }
            catch { /* 不影响页面请求 */ }
            return result;
        };
        const open = XMLHttpRequest.prototype.open, send = XMLHttpRequest.prototype.send;
        const urls = new WeakMap<XMLHttpRequest, URL>();
        XMLHttpRequest.prototype.open = function (...args: any[]) {
            try {
                const url = new URL(String(args[1]), location.href);
                if (interested(url))
                    urls.set(this, url);
                else
                    urls.delete(this);
            }
            catch {
                urls.delete(this);
            }
            return Reflect.apply(open, this, args as any);
        };
        XMLHttpRequest.prototype.send = function (...args) {
            const url = urls.get(this);
            const route = currentRoute();
            if (url)
                this.addEventListener('error', () => {
                    const owner = url.searchParams.get('v');
                    if (owner)
                        responseProblem(owner, 'request');
                }, { once: true });
            if (url)
                this.addEventListener('load', () => {
                    try {
                        const text = this.responseType === 'json' ? JSON.stringify(this.response) : this.responseType === '' || this.responseType === 'text' ? this.responseText : '';
                        inspect(url, this.status, text, route);
                    }
                    catch { /* 保留页面响应 */ }
                }, { once: true });
            return Reflect.apply(send, this, args);
        };
        function fetchTedMetadata(owner: string): Promise<CaptionTrack[] | undefined> {
            if (!isTed())
                return Promise.resolve(undefined);
            const existing = catalogs.get(owner);
            if (existing?.length)
                return Promise.resolve(existing);
            const inflight = fetchedTedMeta.get(owner);
            if (inflight)
                return inflight;
            const attempts = tedMetaAttempts.get(owner) ?? 0;
            if (attempts >= TED_META_MAX_ATTEMPTS)
                return Promise.resolve(undefined);
            const entries = performance.getEntriesByType('resource');
            let metaUrl = '';
            for (let i = entries.length - 1; i >= 0; i--) {
                const name = entries[i]!.name;
                if (/^https:\/\/[^/]*ted\.com\/.*\/metadata\.json(?:\?|$)/u.test(name)) {
                    metaUrl = name;
                    break;
                }
            }
            if (!metaUrl)
                return Promise.resolve(undefined);
            // 仅按真实请求限次
            const nextAttempt = attempts + 1;
            setTedAttempts(owner, nextAttempt);
            const route = location.href;
            const task = original(metaUrl).then(async r => {
                if (route !== location.href) {
                    setTedAttempts(owner, attempts);
                    return undefined;
                }
                if (!r.ok) {
                    if (nextAttempt >= TED_META_MAX_ATTEMPTS)
                        post({ type: 'catalog', videoKey: owner, tracks: [] });
                    return undefined;
                }
                const text = await r.text();
                if (text.length >= 2000000) {
                    setTedAttempts(owner, TED_META_MAX_ATTEMPTS);
                    post({ type: 'catalog', videoKey: owner, tracks: [] });
                    return undefined;
                }
                const tracks = captionTracks(JSON.parse(text));
                if (tracks.length) {
                    catalog(owner, tracks);
                    return tracks;
                }
                setTedAttempts(owner, TED_META_MAX_ATTEMPTS);
                post({ type: 'catalog', videoKey: owner, tracks: [] });
                return undefined;
            }).catch(() => {
                if (nextAttempt >= TED_META_MAX_ATTEMPTS)
                    post({ type: 'catalog', videoKey: owner, tracks: [] });
                return undefined;
            }).finally(() => {
                if (fetchedTedMeta.get(owner) === task)
                    fetchedTedMeta.delete(owner);
            });
            fetchedTedMeta.set(owner, task);
            return task;
        }
        function captionLabel(name: any): string {
            if (typeof name === 'string')
                return name;
            if (typeof name?.simpleText === 'string')
                return name.simpleText;
            if (Array.isArray(name?.runs))
                return name.runs.map((r: any) => typeof r?.text === 'string' ? r.text : '').join('');
            return '';
        }
        function rendererTracks(renderer: any): any[] {
            if (!Array.isArray(renderer?.captionTracks))
                return [];
            return renderer.captionTracks.filter((t: any) => typeof t?.languageCode === 'string' && t.languageCode).map((t: any) => {
                const label = captionLabel(t.name) || t.languageCode;
                return {
                    languageCode: t.languageCode,
                    ...(t.kind ? { kind: t.kind } : {}),
                    ...(t.vssId ? { vss_id: t.vssId } : {}),
                    name: typeof t.trackName === 'string' ? t.trackName : '',
                    displayName: label,
                    languageName: label,
                };
            });
        }
        function stripTranslation(track: any) {
            const next = { ...track };
            delete next.translationLanguage;
            return next;
        }
        function pickYouTubeTrack(tracks: any[], requested: string | undefined, current: any, renderer: any) {
            const keyOf = (t: any) => `${t.languageCode}:${t.kind || 'manual'}`;
            const sameLang = (lang: string) => tracks.find(t => t.languageCode === lang && t.kind !== 'asr')
                ?? tracks.find(t => t.languageCode === lang);
            if (requested)
                return tracks.find(t => keyOf(t) === requested);
            if (current?.languageCode) {
                const matched = tracks.find(t => keyOf(t) === keyOf(current)) ?? sameLang(current.languageCode);
                if (matched)
                    return matched;
            }
            const audioIdx = typeof renderer?.defaultAudioTrackIndex === 'number' ? renderer.defaultAudioTrackIndex : 0;
            const captionIdx = renderer?.audioTracks?.[audioIdx]?.defaultCaptionTrackIndex;
            const defaultLang = (typeof captionIdx === 'number' ? renderer?.captionTracks?.[captionIdx]?.languageCode : undefined)
                ?? tracks.find(t => t.is_default || t.isDefault)?.languageCode;
            if (defaultLang) {
                const matched = sameLang(defaultLang);
                if (matched)
                    return matched;
            }
            return [...tracks].sort((a, b) => Number(a.kind === 'asr') - Number(b.kind === 'asr'))[0];
        }
        function pickExternalTrack(tracks: CaptionTrack[] | undefined, requested?: string) {
            if (!tracks?.length)
                return undefined;
            if (requested)
                return tracks.find(t => t.id === requested);
            if (isTed())
                return tracks.find(t => t.language.toLowerCase() === 'en') ?? tracks[0];
            return tracks.slice().sort((a, b) => Number(a.automatic) - Number(b.automatic))[0];
        }
        function fetchExternalSource(key: string, external: CaptionTrack) {
            if (!external.url)
                return;
            try {
                const url = new URL(external.url, location.href);
                if (url.protocol !== 'https:')
                    return;
                // 仅请求已观察到的字幕地址
                assets.set(url.href, { owner: key, track: external });
                void window.fetch(url.href).catch(() => post({ type: 'source-error', videoKey: key }));
            }
            catch {
                post({ type: 'source-error', videoKey: key });
            }
        }
        window.addEventListener('message', event => {
            if (event.source !== window || event.origin !== location.origin || event.data?.protocol !== SUBTITLE_BRIDGE || !['acquire', 'acquire-target', 'probe', 'restore', 'watch-native', 'source-result'].includes(event.data.type))
                return;
            if (event.data.type === 'source-result') {
                const d = event.data;
                const id = d.videoKey + ':' + d.trackKey;
                if (d.valid === true) {
                    validated.add(id);
                    while (validated.size > 20)
                        validated.delete(validated.values().next().value!);
                }
                else {
                    validated.delete(id);
                    records.delete(id);
                    records.delete(d.videoKey);
                }
                if (pending && pending.key === d.videoKey && pending.token === d.attemptId && (!pending.trackKey || pending.trackKey === d.trackKey)) {
                    if (d.valid === true)
                        finish();
                    else
                        pending.error = 'parse';
                }
                return;
            }
            if (event.data.type === 'watch-native') {
                monitoring = true;
                monitorAfter = Date.now() + 1000;
                nativeSignature = signature();
                return;
            }
            if (event.data.type === 'restore') {
                monitoring = false;
                finish();
                if (saved && saved.key === event.data.videoKey) {
                    const p = player(saved.key);
                    if (p?.getVideoData?.().video_id === saved.key) {
                        try {
                            if (saved.enabled) {
                                if ((saved.track as any)?.languageCode)
                                    p.setOption?.('captions', 'track', saved.track);
                            }
                            else
                                p.unloadModule?.('captions');
                        }
                        catch { /* 不阻塞清理 */ }
                    }
                    saved = undefined;
                }
                lastRequest = '';
                return;
            }
            if (event.data.type === 'probe') {
                if (monitoring) {
                    const next = signature();
                    if (Date.now() < monitorAfter)
                        nativeSignature = next;
                    else if (next !== nativeSignature) {
                        nativeSignature = next;
                        post({ type: 'native-changed', videoKey: player()?.getVideoData?.().video_id ?? bili?.videoKey });
                    }
                }
                if (location.hostname.endsWith('bilibili.com')) {
                    const w = window as any;
                    const initial = w.__INITIAL_STATE__;
                    const ep = initial?.epInfo ?? initial?.mediaInfo?.episodes?.find((e: any) => String(e.id) === location.pathname.match(/ep(\d+)/)?.[1]);
                    const info = w.player?.getVideoInfo?.() ?? w.player?.getManifest?.() ?? ep;
                    const nowRoute = currentRoute();
                    if (info?.cid && (bili?.route !== nowRoute || bili.videoKey !== String(info.cid))) {
                        bili = { route: nowRoute, videoKey: String(info.cid), tracks: [] };
                        post({ type: 'metadata', videoKey: bili.videoKey });
                    }
                }
                if (bili?.route === currentRoute())
                    post({ type: 'metadata', videoKey: bili.videoKey });
                if (isTed() && !catalogs.has(location.pathname))
                    void fetchTedMetadata(location.pathname);
                return;
            }
            if (event.data.type === 'acquire-target') {
                const key = event.data.videoKey;
                const trackKey = event.data.trackKey;
                const revision = event.data.revision;
                if (typeof key !== 'string' || typeof trackKey !== 'string' || !Number.isSafeInteger(revision))
                    return;
                const cacheId = key + ':' + trackKey;
                const cachedTarget = targetRecords.get(cacheId);
                if (cachedTarget) {
                    post({ type: 'target-source', videoKey: key, trackKey, language: cachedTarget.language, revision, platform: 'ted', text: cachedTarget.text });
                    return;
                }
                const targetTrack = catalogs.get(key)?.find(t => t.id === trackKey);
                if (!targetTrack?.url) {
                    post({ type: 'target-error', videoKey: key, trackKey, revision });
                    return;
                }
                try {
                    const url = new URL(targetTrack.url, location.href);
                    if (url.protocol !== 'https:') {
                        post({ type: 'target-error', videoKey: key, trackKey, revision });
                        return;
                    }
                    const route = location.href;
                    void original(url.href).then(async r => {
                        if (route !== location.href || !r.ok) {
                            post({ type: 'target-error', videoKey: key, trackKey, revision });
                            return;
                        }
                        const text = await r.text();
                        if (!text.trim() || text.length > SUBTITLE_SOURCE_MAX_CHARS) {
                            post({ type: 'target-error', videoKey: key, trackKey, revision });
                            return;
                        }
                        targetRecords.set(cacheId, { language: targetTrack.language, text });
                        while (targetRecords.size > 8)
                            targetRecords.delete(targetRecords.keys().next().value!);
                        post({ type: 'target-source', videoKey: key, trackKey, language: targetTrack.language, revision, platform: 'ted', text });
                    }).catch(() => post({ type: 'target-error', videoKey: key, trackKey, revision }));
                }
                catch {
                    post({ type: 'target-error', videoKey: key, trackKey, revision });
                }
                return;
            }
            const key = event.data.videoKey;
            if (typeof key !== 'string' || key.length > 500)
                return;
            const requested = typeof event.data.trackKey === 'string' ? event.data.trackKey : undefined;
            const available = catalogs.get(key);
            if (available)
                catalog(key, available);
            const cached = requested ? records.get(key + ':' + requested) : records.get(key);
            if (cached && validated.has(key + ':' + (cached as {
                trackKey: string;
            }).trackKey)) {
                post(cached);
                return;
            }
            if (Date.now() < cooldown) {
                post({ type: 'rate-limit', videoKey: key });
                return;
            }
            if (lastRequest === key + ':' + (requested ?? ''))
                return;
            lastRequest = key + ':' + (requested ?? '');
            const external = pickExternalTrack(available, requested);
            if (external?.url) {
                fetchExternalSource(key, external);
                return;
            }
            if (isTed() && !available) {
                void fetchTedMetadata(key).then(tracks => {
                    const found = pickExternalTrack(tracks, requested);
                    if (found?.url)
                        fetchExternalSource(key, found);
                    else {
                        lastRequest = '';
                        post({ type: 'source-error', videoKey: key, reason: 'no-track' });
                    }
                });
                return;
            }
            if (location.hostname.endsWith('youtube.com')) {
                const p = player(key);
                if (!p) {
                    lastRequest = '';
                    post({ type: 'source-error', videoKey: key, reason: 'no-track' });
                    return;
                }
                const ticket = ++generation;
                pending = { key, trackKey: requested, token: ticket };
                const cc = () => document.querySelector<HTMLButtonElement>('.ytp-subtitles-button');
                try {
                    const initial = p.getOption?.('captions', 'track');
                    saved = { key, track: initial && typeof initial === 'object' ? { ...initial, ...(initial.translationLanguage ? { translationLanguage: { ...initial.translationLanguage } } : {}) } : initial, enabled: cc()?.getAttribute('aria-pressed') === 'true' };
                }
                catch {
                    saved = { key, track: undefined, enabled: cc()?.getAttribute('aria-pressed') === 'true' };
                }
                let ticks = 0, selected = false, reselected = false, fallback = false, reloaded = false, cycled = false, sawTrack = false, replayed = false;
                let chosenTrack: unknown;
                const select = () => {
                    if (ticket !== generation || !pending)
                        return;
                    if (p.getVideoData?.().video_id !== key) {
                        finish();
                        return;
                    }
                    if (Date.now() < cooldown) {
                        finish();
                        return;
                    }
                    ticks++;
                    try {
                        const value = p.getOption?.('captions', 'tracklist');
                        const nativeTracks = Array.isArray(value) && value.length ? value : undefined;
                        let renderer: any;
                        try {
                            renderer = p.getPlayerResponse?.()?.captions?.playerCaptionsTracklistRenderer;
                        }
                        catch { /* 忽略播放器响应异常 */ }
                        const liveTrack = p.getOption?.('captions', 'track');
                        if (!selected && saved?.key === key && !(saved.track as any)?.languageCode && liveTrack?.languageCode)
                            saved.track = { ...liveTrack, ...(liveTrack.translationLanguage ? { translationLanguage: { ...liveTrack.translationLanguage } } : {}) };
                        const currentTrack = (saved?.track as any)?.languageCode ? saved!.track : liveTrack;
                        const fallbackTracks = nativeTracks ?? rendererTracks(renderer);
                        const tracks = fallbackTracks.length ? fallbackTracks : (currentTrack as any)?.languageCode ? [stripTranslation(currentTrack)] : [];
                        const trackKey = (t: any) => `${t.languageCode}:${t.kind || 'manual'}`;
                        catalog(key, tracks.map((t: any) => ({ id: trackKey(t), language: t.languageCode ?? '', label: t.displayName ?? t.languageName ?? t.languageCode ?? '', automatic: t.kind === 'asr' })));
                        const track = pickYouTubeTrack(tracks, requested, currentTrack, renderer);
                        if (track) {
                            sawTrack = true;
                            pending.trackKey = trackKey(track);
                            if (!replayed) {
                                replayed = true;
                                const raw = records.get(key + ':' + pending.trackKey);
                                if (raw)
                                    post({ ...raw as object, attemptId: ticket });
                            }
                            if (!selected) {
                                selected = true;
                                const base = !nativeTracks && (currentTrack as any)?.languageCode && trackKey(currentTrack) === trackKey(track) ? currentTrack : track;
                                chosenTrack = stripTranslation(base);
                                p.setOption?.('captions', 'track', chosenTrack);
                            }
                        }
                    }
                    catch { /* 等待正文后决定兜底 */ }
                    // 选轨不等于正文已到达
                    if (ticks >= 7 && !fallback) {
                        fallback = true;
                        const button = cc();
                        try {
                            const live = p.getOption?.('captions', 'track');
                            if (chosenTrack && !reselected && live?.translationLanguage?.languageCode) {
                                reselected = true;
                                p.setOption?.('captions', 'track', chosenTrack);
                            }
                            if (button && button.getAttribute('aria-pressed') !== 'true')
                                button.click();
                            else {
                                reloaded = true;
                                p.setOption?.('captions', 'reload', true);
                            }
                        }
                        catch { /* 继续等待有限时间 */ }
                    }
                    if (ticks >= 15 && fallback && !reloaded) {
                        reloaded = true;
                        try {
                            p.setOption?.('captions', 'reload', true);
                        }
                        catch { /* 保留原错误 */ }
                    }
                    if (ticks >= 23 && !cycled) {
                        cycled = true;
                        const button = cc();
                        try {
                            if (button?.getAttribute('aria-pressed') === 'true') {
                                button.click();
                                acquisition = setTimeout(() => {
                                    if (ticket !== generation || !pending)
                                        return;
                                    try {
                                        if (button.getAttribute('aria-pressed') !== 'true')
                                            button.click();
                                    }
                                    catch { /* 等待超时 */ }
                                    acquisition = setTimeout(select, 250);
                                }, 100);
                                return;
                            }
                        }
                        catch { /* 等待超时 */ }
                    }
                    if (ticks < 32)
                        acquisition = setTimeout(select, 250);
                    else
                        finish(pending.error ?? (sawTrack ? 'no-response' : 'no-track'));
                };
                try {
                    p.loadModule?.('captions');
                }
                catch { /* 使用原生加载兜底 */ }
                acquisition = setTimeout(select, 100);
            }
            else if (bili?.videoKey === key) {
                const track = [...bili.tracks].sort((a, b) => Number(!!a.ai_type) - Number(!!b.ai_type))[0];
                if (!track) {
                    document.querySelector<HTMLButtonElement>('.bpx-player-ctrl-subtitle, .squirtle-subtitle')?.click();
                    post({ type: 'unavailable', videoKey: key });
                    return;
                }
                try {
                    const url = new URL(track.subtitle_url.startsWith('//') ? 'https:' + track.subtitle_url : track.subtitle_url);
                    if (url.protocol === 'https:' && (url.hostname === 'aisubtitle.hdslb.com' || url.hostname.endsWith('.hdslb.com')))
                        void window.fetch(url.href).catch(() => post({ type: 'source-error', videoKey: key }));
                }
                catch {
                    post({ type: 'source-error', videoKey: key });
                }
            }
        });
    },
});
