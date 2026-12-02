import { createApp } from 'vue';
import { SUBTITLE_BRIDGE, VIDEO_SWITCH_DEBOUNCE_MS, subtitleRouteKey } from '@/shared/subtitles';
import { identifyVideo } from '@/features/subtitles/adapters';
import { createSubtitleController } from '@/features/subtitles/controller';
import SubtitleOverlay from '@/features/subtitles/ui/SubtitleOverlay.vue';
import css from '@/features/subtitles/ui/subtitles.css?inline';
export default defineContentScript({
    matches: ['http://*/*', 'https://*/*'], allFrames: true, runAt: 'document_end',
    main(ctx) {
        let biliKey: string | undefined;
        let route = subtitleRouteKey(location.href);
        const isBilibili = () => /(?:^|\.)bilibili\.com$/u.test(location.hostname);
        const isTed = () => /(?:^|\.)ted\.com$/u.test(location.hostname);
        let current: {
            video: HTMLVideoElement;
            key: string;
            anchor: Element | null;
            dispose: () => void;
            valid: () => boolean;
            keep: () => boolean;
            needsProbe: () => boolean;
        } | undefined;
        let pending: ReturnType<typeof setTimeout> | undefined;
        let wanted = '';
        function clearPending() {
            if (pending === undefined)
                return;
            clearTimeout(pending);
            pending = undefined;
            wanted = '';
        }
        function postProbe() {
            window.postMessage({ protocol: SUBTITLE_BRIDGE, type: 'probe' }, location.origin);
        }
        function discover() {
            if (ctx.isInvalid)
                return;
            const nextRoute = subtitleRouteKey(location.href);
            if (nextRoute !== route) {
                route = nextRoute;
                biliKey = undefined;
                current?.dispose();
                current = undefined;
                clearPending();
            }
            if (document.hidden) {
                clearPending();
                return;
            }
            const videos = [...document.querySelectorAll('video')];
            // 仅按需发送探测消息
            if ((isBilibili() && !biliKey && videos.length > 0) || current?.needsProbe())
                postProbe();
            const candidates = videos.flatMap(video => {
                const adapter = identifyVideo(video, biliKey);
                return adapter ? [adapter] : [];
            }).filter(a => a.meta.platform !== 'generic' || /(?:^|\.)(udemy|coursera)\.(com|org)$/u.test(location.hostname) || [...a.video.textTracks].some(t => t.kind === 'captions' || t.kind === 'subtitles'))
                .filter(a => { const r = a.video.getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth; })
                .sort((a, b) => Number(a.video.paused) - Number(b.video.paused) || b.video.clientWidth * b.video.clientHeight - a.video.clientWidth * a.video.clientHeight);
            const adapter = (current?.keep() ? candidates.find(c => c.video === current?.video) : undefined) ?? candidates[0];
            if (!adapter) {
                current?.dispose();
                current = undefined;
                clearPending();
                return;
            }
            const anchorReady = !adapter.anchor || current?.anchor === adapter.anchor || current?.keep();
            if (current?.video === adapter.video && current.key === adapter.meta.videoKey && current.valid() && anchorReady)
                return;
            const key = adapter.meta.platform + ':' + adapter.meta.videoKey + ':' + (adapter.anchor ? (adapter.cc === adapter.anchor ? 'cc' : 'fb') : 'fl');
            if (wanted === key)
                return;
            current?.dispose();
            current = undefined;
            clearPending();
            wanted = key;
            pending = setTimeout(() => {
                pending = undefined;
                if (ctx.isInvalid || document.hidden || !adapter.video.isConnected) {
                    wanted = '';
                    return;
                }
                const controller = createSubtitleController(adapter);
                const host = document.createElement('wuji-video-subtitles');
                host.setAttribute('translate', 'no');
                host.className = 'notranslate';
                host.style.cssText = 'position:absolute;inset:0;pointer-events:none;z-index:2147483645';
                const oldPosition = adapter.container.style.position;
                const changed = getComputedStyle(adapter.container).position === 'static';
                if (changed)
                    adapter.container.style.position = 'relative';
                const shadow = host.attachShadow({ mode: 'open' });
                const style = document.createElement('style');
                style.textContent = css;
                shadow.append(style);
                const mount = document.createElement('div');
                shadow.append(mount);
                adapter.container.append(host);
                const button = document.createElement('wuji-video-button');
                button.setAttribute('translate', 'no');
                button.className = 'notranslate';
                const floating = !adapter.anchor;
                button.style.cssText = floating ? 'position:absolute;right:12px;top:min(56px,max(12px,calc(100% - 96px)));z-index:2147483646;pointer-events:none' : 'display:inline-flex;align-items:center;justify-content:center;flex:none;height:100%;vertical-align:top';
                if (adapter.anchor)
                    adapter.anchor.before(button);
                else
                    adapter.container.append(button);
                const syncAnchor = () => {
                    if (!adapter.anchor) return;
                    const rect = adapter.anchor.getBoundingClientRect();
                    if (rect.width > 0) button.style.width = `${Math.min(40, Math.max(32, rect.width))}px`;
                    if (rect.height > 0) {
                        button.style.height = `${rect.height}px`;
                        button.toggleAttribute('data-compact', rect.height <= 26);
                    }
                };
                if (adapter.anchor) {
                    const cs = getComputedStyle(adapter.anchor);
                    button.style.marginTop = cs.marginTop;
                    button.style.marginBottom = cs.marginBottom;
                    if (adapter.meta.platform === 'bilibili') button.style.marginRight = '4px';
                    syncAnchor();
                }
                const buttonRoot = button.attachShadow({ mode: 'open' });
                const buttonStyle = document.createElement('style');
                buttonStyle.textContent = css;
                buttonRoot.append(buttonStyle);
                const syncLayout = () => {
                    const width = host.clientWidth || adapter.container.clientWidth;
                    const height = host.clientHeight || adapter.container.clientHeight;
                    if (width > 0 && height > 0) {
                        // 亚线性缩放并约束超宽屏
                        const effectiveWidth = Math.min(width, height * 1.78);
                        const fontSize = Math.round(Math.max(15, Math.min(38, 10 + effectiveWidth * 0.0155)));
                        host.style.setProperty('--wuji-subtitle-font', `${fontSize}px`);
                        host.style.setProperty('--wuji-player-width', `${width}px`);
                        button.style.setProperty('--wuji-player-width', `${width}px`);
                    }
                    syncAnchor();
                };
                const resize = new ResizeObserver(syncLayout);
                resize.observe(host);
                syncLayout();
                const app = createApp(SubtitleOverlay, { controller, buttonRoot, floating, container: adapter.container });
                app.mount(mount);
                const fullscreen = () => {
                    const full = document.fullscreenElement;
                    if (full === adapter.video) {
                        controller.stop();
                        controller.state.status = 'subtitleFullscreenUnsupported';
                        return;
                    }
                    const parent = full && full.contains(adapter.video) ? full : adapter.container;
                    parent.append(host);
                    if (floating)
                        parent.append(button);
                    requestAnimationFrame(syncLayout);
                };
                document.addEventListener('fullscreenchange', fullscreen);
                const pip = () => { controller.stop(); controller.state.status = 'subtitleFullscreenUnsupported'; };
                adapter.video.addEventListener('enterpictureinpicture', pip);
                wanted = '';
                current = { video: adapter.video, key: adapter.meta.videoKey, anchor: adapter.anchor, valid: () => host.isConnected && button.isConnected && (!adapter.anchor || adapter.anchor.isConnected), keep: () => controller.state.enabled, needsProbe: () => controller.state.enabled || (isTed() && !controller.state.catalogSettled && controller.state.tracks.length === 0), dispose() {
                        resize.disconnect();
                        controller.dispose();
                        app.unmount();
                        host.remove();
                        button.remove();
                        document.removeEventListener('fullscreenchange', fullscreen);
                        adapter.video.removeEventListener('enterpictureinpicture', pip);
                        if (changed && adapter.container.style.position === 'relative')
                            adapter.container.style.position = oldPosition;
                    } };
                if (current.needsProbe())
                    postProbe();
            }, VIDEO_SWITCH_DEBOUNCE_MS);
        }
        const bridge = (e: MessageEvent) => {
            if (e.source === window && e.origin === location.origin && e.data?.protocol === SUBTITLE_BRIDGE && e.data.type === 'metadata' && typeof e.data.videoKey === 'string') {
                const nextRoute = subtitleRouteKey(location.href);
                if (nextRoute !== route) {
                    route = nextRoute;
                    clearPending();
                    current?.dispose();
                    current = undefined;
                }
                if (biliKey !== e.data.videoKey) {
                    biliKey = e.data.videoKey;
                    if (!document.hidden)
                        discover();
                }
            }
        };
        const visibility = () => {
            if (document.hidden)
                clearPending();
            else
                discover();
        };
        window.addEventListener('message', bridge);
        document.addEventListener('visibilitychange', visibility);
        const timer = setInterval(discover, 1000);
        discover();
        ctx.onInvalidated(() => { clearInterval(timer); clearPending(); current?.dispose(); window.removeEventListener('message', bridge); document.removeEventListener('visibilitychange', visibility); });
    },
});
