import { browser } from 'wxt/browser';
import { SUBTITLE_PORT, SUBTITLE_PREFS, SUBTITLE_SOURCE_CACHE_MAX_BYTES, SUBTITLE_SOURCE_CACHE_MAX_ENTRIES, isSubtitleRequest, parseStoredSubtitlePreferences, parseStrictSubtitlePreferences } from '@/shared/subtitles';
import { isTranslationLanguage } from '@/shared/languages';
import { translateSubtitles } from '@/services/translation/subtitle-engine';
import { ModelRequestError } from '@/services/translation/model-client';
import type { MatchedTerminology } from '@/shared/glossary';
interface Snapshot {
    fingerprint: string;
}
export function registerSubtitleBackground<T extends Snapshot>(deps: {
    disabled: (frame: string, top?: string) => Promise<boolean>;
    settings: () => Promise<unknown>;
    snapshot: () => Promise<T>;
    match: (texts: string[], target: string, host: string, snapshot: T) => Promise<MatchedTerminology[]>;
}) {
    let cacheWrites: Promise<unknown> = Promise.resolve();
    let prefsWrites: Promise<unknown> = Promise.resolve();
    const leases = new Map<string, {
        owner: object;
        until: number;
    }>();
    const jobs = new Map<number, () => void>();
    browser.runtime.onConnect.addListener(port => {
        if (port.name !== SUBTITLE_PORT)
            return;
        const sender = port.sender;
        if (sender?.id !== browser.runtime.id || sender.tab?.id === undefined || !sender.url || !/^https?:/u.test(sender.url)) {
            port.disconnect();
            return;
        }
        const tab = sender.tab.id, url = sender.url;
        const controllers = new Map<string, AbortController>();
        let closed = false;
        const send = (data: unknown) => {
            if (!closed)
                try {
                    port.postMessage(data);
                }
                catch {
                    stop();
                }
        };
        const stop = () => {
            closed = true;
            for (const c of controllers.values())
                c.abort();
            controllers.clear();
        };
        const onSettingsChanged = (changes: Record<string, unknown>, area: string) => {
            if (closed || area !== 'local')
                return;
            if ('translation:target' in changes || Object.keys(changes).some(k => k.startsWith('siteRules:') || k.startsWith('model:') || k.startsWith('glossary')))
                send({ type: 'settings-invalidated' });
        };
        browser.storage?.onChanged?.addListener(onSettingsChanged);
        port.onDisconnect.addListener(() => {
            stop();
            browser.storage?.onChanged?.removeListener(onSettingsChanged);
            for (const [key, lease] of leases)
                if (lease.owner === port)
                    leases.delete(key);
            if (jobs.get(tab) === stop)
                jobs.delete(tab);
        });
        port.onMessage.addListener((r: unknown) => { void handle(r).catch(() => send({ type: 'failed', error: 'network' })); });
        async function handle(r: unknown) {
            if (closed || !r || typeof r !== 'object')
                return;
            const m = r as Record<string, unknown>;
            if (m.type === 'keepalive')
                return;
            if (m.type === 'cancel' && typeof m.requestId === 'string') {
                controllers.get(m.requestId)?.abort();
                return;
            }
            if (m.type === 'prefs:set') {
                const clean = parseStrictSubtitlePreferences(m.preferences);
                if (!clean) {
                    send({ type: 'prefs:saved', ok: false });
                    return;
                }
                const task = prefsWrites.catch(() => undefined).then(async () => {
                    try {
                        if (await deps.disabled(url, sender?.tab?.url)) {
                            send({ type: 'disabled' });
                            for (const c of controllers.values())
                                c.abort();
                            return;
                        }
                        await browser.storage.local.set({ [SUBTITLE_PREFS]: clean });
                        send({ type: 'prefs:saved', ok: true });
                    }
                    catch {
                        send({ type: 'prefs:saved', ok: false });
                    }
                });
                prefsWrites = task.catch(() => undefined);
                await task;
                return;
            }
            if (await deps.disabled(url, sender?.tab?.url)) {
                send({ type: 'disabled' });
                for (const c of controllers.values())
                    c.abort();
                return;
            }
            if (closed)
                return;
            if (m.type === 'source:claim' && typeof m.key === 'string' && m.key.length < 1000) {
                const id = new URL(url).origin + ':' + m.key + ':' + String(m.trackKey ?? '');
                for (const [key, lease] of leases)
                    if (lease.until < Date.now())
                        leases.delete(key);
                const lease = leases.get(id);
                const granted = !lease || lease.until < Date.now() || lease.owner === port;
                if (granted)
                    leases.set(id, { owner: port, until: Date.now() + 12000 });
                send({ type: 'source:lease', granted, key: m.key, trackKey: m.trackKey });
                return;
            }
            if (m.type === 'init') {
                const settings = await deps.settings();
                await prefsWrites.catch(() => undefined);
                let preferences: ReturnType<typeof parseStoredSubtitlePreferences>;
                try {
                    const stored = await browser.storage?.local?.get(SUBTITLE_PREFS);
                    preferences = parseStoredSubtitlePreferences(stored?.[SUBTITLE_PREFS]);
                }
                catch {
                    preferences = undefined;
                }
                if (!closed)
                    send({ type: 'ready', settings, preferences });
                return;
            }
            if (m.type === 'source:get' && typeof m.key === 'string' && m.key.length < 1000) {
                const key = 'subtitle:source:' + new URL(url).origin + ':' + m.key;
                let all: Record<string, unknown>;
                try {
                    all = await browser.storage.session.get(null);
                }
                catch {
                    send({ type: 'source', key: m.key });
                    return;
                }
                const entries = Object.entries(all).filter(([k]) => k.startsWith(key + ':track:'))
                    .map(([, v]) => v as {
                    at: number;
                    source: {
                        automatic?: boolean;
                    };
                })
                    .filter(v => Date.now() - v.at < 30 * 60 * 1000)
                    .sort((a, b) => Number(!!a.source.automatic) - Number(!!b.source.automatic) || b.at - a.at);
                send({ type: 'source', key: m.key, source: entries.find(e => !m.trackKey || (e.source as {
                        trackKey?: string;
                    }).trackKey === m.trackKey)?.source, sources: entries.map(e => e.source) });
                return;
            }
            if (m.type === 'source:put' && typeof m.key === 'string' && m.key.length < 1000 && m.source) {
                const key = 'subtitle:source:' + new URL(url).origin + ':' + m.key + ':track:' + encodeURIComponent(String((m.source as {
                    trackKey?: string;
                }).trackKey ?? ''));
                const record = { at: Date.now(), source: m.source };
                cacheWrites = cacheWrites.catch(() => undefined).then(async () => {
                    try {
                        const incoming = JSON.stringify(record).length * 2;
                        if (incoming > SUBTITLE_SOURCE_CACHE_MAX_BYTES)
                            return;
                        const all = await browser.storage.session.get(null);
                        const entries = Object.entries(all).filter(([k]) => k.startsWith('subtitle:source:') && k !== key)
                            .sort((a, b) => ((a[1] as {
                            at: number;
                        })?.at ?? 0) - ((b[1] as {
                            at: number;
                        })?.at ?? 0));
                        let bytes = incoming + entries.reduce((sum, [, v]) => sum + JSON.stringify(v).length * 2, 0);
                        const remove: string[] = [];
                        while (entries.length && (bytes > SUBTITLE_SOURCE_CACHE_MAX_BYTES || entries.length + 1 > SUBTITLE_SOURCE_CACHE_MAX_ENTRIES)) {
                            const [old, value] = entries.shift()!;
                            remove.push(old);
                            bytes -= JSON.stringify(value).length * 2;
                        }
                        if (remove.length)
                            await browser.storage.session.remove(remove);
                        await browser.storage.session.set({ [key]: record });
                    }
                    catch { /* 缓存失败不影响翻译 */ }
                });
                await cacheWrites;
                return;
            }
            if (!isSubtitleRequest(r) || !isTranslationLanguage(r.target) || controllers.size >= 1)
                return;
            if (jobs.get(tab) !== stop)
                jobs.get(tab)?.();
            jobs.set(tab, stop);
            const controller = new AbortController();
            controllers.set(r.requestId, controller);
            const timer = setTimeout(() => controller.abort(), 28000);
            try {
                const snapshot = await deps.snapshot();
                const result = await translateSubtitles(r, url, snapshot.fingerprint, texts => deps.match(texts, r.target, new URL(url).hostname, snapshot), controller.signal);
                if (!controller.signal.aborted)
                    send({ type: 'completed', requestId: r.requestId, revision: r.revision, result });
            }
            catch (error) {
                send({ type: 'failed', requestId: r.requestId, revision: r.revision, error: controller.signal.aborted ? 'cancelled' : error instanceof ModelRequestError ? error.code : error instanceof Error && error.message === 'budget' ? 'budget' : 'invalid-response' });
            }
            finally {
                clearTimeout(timer);
                controllers.delete(r.requestId);
            }
        }
    });
}
