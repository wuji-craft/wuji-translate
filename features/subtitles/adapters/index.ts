import type { VideoMeta } from '@/shared/subtitles';
export interface VideoAdapter {
    video: HTMLVideoElement;
    container: HTMLElement;
    anchor: Element | null;
    cc: HTMLElement | null;
    nativeSelector: string;
    meta: VideoMeta;
}
export function identifyVideo(video: HTMLVideoElement, biliKey?: string): VideoAdapter | undefined {
    const host = location.hostname;
    const platform = host.endsWith('youtube.com') ? 'youtube' : host.endsWith('bilibili.com') ? 'bilibili' : /^(?:x|twitter)\.com$/u.test(host) ? 'x' : /(?:^|\.)ted\.com$/u.test(host) ? 'ted' : 'generic';
    const rect = video.getBoundingClientRect();
    if (rect.width < 180 || rect.height < 100 || video.closest('[aria-hidden="true"]') || (video.muted && video.loop && !video.controls && platform === 'generic'))
        return;
    const shorts = location.pathname.startsWith('/shorts/');
    const container = (platform === 'youtube' ? video.closest(shorts ? 'ytd-reel-video-renderer, .html5-video-player' : '#movie_player') :
        platform === 'bilibili' ? video.closest('.bpx-player-container, .bilibili-player, #bilibili-player, .squirtle-video-wrap') :
            platform === 'x' ? video.closest('[data-testid="videoPlayer"]') : video.closest('media-controller, .video-js, [data-purpose="video-player"], .rc-VideoMiniPlayer, .rc-VideoPlayer, .vp-video-wrapper') ?? video.parentElement) as HTMLElement | null;
    if (!container)
        return;
    const src = video.currentSrc || video.src;
    const media = /\/(?:ext_tw_video(?:_thumb)?|amplify_video(?:_thumb)?)\/(\d+)/u.exec(src + ' ' + video.poster)?.[1];
    const article = video.closest('article');
    const key = platform === 'youtube' ? (shorts ? location.pathname.split('/')[2] : new URL(location.href).searchParams.get('v')) :
        platform === 'bilibili' ? biliKey : platform === 'x' ? (media || (article ? 'tweet:' + (article?.querySelector('a[href*="/status/"]')?.getAttribute('href')?.match(/status\/(\d+)/)?.[1] ?? location.pathname.match(/status\/(\d+)/)?.[1] ?? 'unknown') + ':' + [...(article ?? document).querySelectorAll('video')].indexOf(video) : undefined)) : platform === 'ted' || /(?:^|\.)(udemy|coursera)\.(com|org)$/u.test(host) ? location.pathname : src || video.querySelector('source')?.src;
    if (!key)
        return;
    const title = platform === 'x' ? article?.querySelector('[data-testid="tweetText"]')?.textContent?.slice(0, 120) : document.title;
    const channel = platform === 'youtube' ? document.querySelector('#owner #channel-name')?.textContent :
        platform === 'bilibili' ? document.querySelector('.up-name')?.textContent : platform === 'x' ? article?.querySelector('[data-testid="User-Name"]')?.textContent : '';
    const biliSubNode = platform === 'bilibili' ? container.querySelector('.bpx-player-ctrl-subtitle-result, [data-i18n="subtitles"]') : null;
    const biliSubBtn = platform === 'bilibili'
        ? ((biliSubNode?.closest('.bpx-player-ctrl-btn') ?? container.querySelector('.bpx-player-ctrl-subtitle') ?? biliSubNode?.parentElement) as HTMLElement | null)
        : null;
    const cc = (platform === 'youtube' ? container.querySelector('.ytp-subtitles-button')
        : platform === 'bilibili' ? biliSubBtn
        : container.querySelector('[data-testid="videoCaption"]')) as HTMLElement | null;
    const anchor = shorts ? null
        : platform === 'bilibili' ? (biliSubBtn ?? container.querySelector('.bpx-player-ctrl-volume, .bpx-player-ctrl-setting'))
        : cc;
    return { video, container, cc, anchor, nativeSelector: platform === 'youtube' ? '.ytp-caption-window-container' : platform === 'bilibili' ? '.bpx-player-subtitle-panel' : platform === 'ted' ? '#subtitles-container' : '',
        meta: { platform, videoKey: key, title: (title ?? '').trim().slice(0, 300), channel: (channel ?? '').trim().slice(0, 150) } };
}
