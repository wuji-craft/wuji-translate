// 全文翻译
import { browser } from 'wxt/browser';
import { defineContentScript } from 'wxt/utils/define-content-script';
import { detectDomDisplay } from '@/features/page-translation/classify';
import { renderScopePreview, type PreviewCopy } from '@/features/page-translation/debug-overlay';
import { previewViewportQueue } from '@/features/page-translation/viewport-queue';
import { startPageSession } from '@/features/page-translation/page-session';
import { pageBatchPort, pageDisplayModeChanged, pageOverviewResumed, pageRouteKey, pageSessionCommand, type PageBatchEvent, type PageBatchItem, type PageSessionStatus, type PageTranslationMode } from '@/shared/page-batch';
import { isDisplayMode } from '@/shared/settings.types';
import { isSupportedPageUrl } from '@/shared/page-support';

function trialPageBatch(items: PageBatchItem[], signal: AbortSignal): Promise<PageBatchEvent> {
  return new Promise(resolve => {
    if (signal.aborted) {
      resolve({ type: 'failed', error: 'timeout' });
      return;
    }
    const port = browser.runtime.connect({ name: pageBatchPort });
    function finish(result: PageBatchEvent) {
      signal.removeEventListener('abort', abort);
      port.onDisconnect.removeListener(disconnect);
      port.onMessage.removeListener(finish);
      try {
        port.disconnect();
      } finally {
        resolve(result);
      }
    }
    const abort = () => finish({ type: 'failed', error: 'timeout' });
    const disconnect = () => finish({ type: 'failed', error: 'network' });
    signal.addEventListener('abort', abort, { once: true });
    port.onDisconnect.addListener(disconnect);
    port.onMessage.addListener(finish);
    try {
      port.postMessage({ items });
    } catch {
      disconnect();
    }
  });
}

export default defineContentScript({
  matches: ['http://*/*', 'https://*/*'],
  registration: 'runtime',
  main(ctx) {
    if (!isSupportedPageUrl(new URL(location.href))) return;
    let dispose: (() => void) | undefined;
    let session: ReturnType<typeof startPageSession> | undefined;
    let sessionMode: PageTranslationMode | undefined;
    let suppressedOverviewRoute: string | undefined;
    let siteDisabled = false;
    const idle: PageSessionStatus = { state: 'idle', applied: 0, skipped: 0 };

    function stopSession() {
      session?.stop();
      session = undefined;
      sessionMode = undefined;
    }

    function clear() {
      dispose?.();
      dispose = undefined;
      stopSession();
    }

    function resume(event: PageTransitionEvent) {
      if (!event.persisted) return;
      suppressedOverviewRoute = undefined;
      siteDisabled = false;
      void browser.runtime.sendMessage({ type: pageOverviewResumed }).catch(() => undefined);
    }

    const onMessage: Parameters<typeof browser.runtime.onMessage.addListener>[0] = (message, sender) => {
      if (sender.id !== browser.runtime.id) return;
      if (message?.type === pageDisplayModeChanged && isDisplayMode(message.displayMode)) {
        session?.setDisplayMode(message.displayMode);
        return;
      }
      if (message?.type === pageSessionCommand) {
        if (message.command === 'routeChanged') {
          const route = pageRouteKey(location.href);
          if (suppressedOverviewRoute !== route) suppressedOverviewRoute = undefined;
          if (session && !session.checkRoute()) stopSession();
          return;
        }
        if (message.command === 'status') return Promise.resolve(session ? { ...session.getStatus(), mode: sessionMode } : idle);
        if (message.command === 'siteAvailabilityChanged') {
          if (typeof message.url === 'string' && URL.canParse(message.url)
            && new URL(message.url).hostname === location.hostname) {
            siteDisabled = message.disabled === true;
            if (siteDisabled) {
              suppressedOverviewRoute = undefined;
              clear();
            }
          }
          return Promise.resolve(idle);
        }
        if (typeof message.url !== 'string' || pageRouteKey(message.url) !== pageRouteKey(location.href)) {
          return Promise.resolve(idle);
        }
        if (message.command === 'stop') {
          if (sessionMode === 'overview') suppressedOverviewRoute = pageRouteKey(location.href);
          stopSession();
          return Promise.resolve(idle);
        }
        if (message.command === 'stopOverview') {
          suppressedOverviewRoute = undefined;
          if (sessionMode === 'overview') stopSession();
          return Promise.resolve(session?.getStatus() ?? idle);
        }
        if ((message.command === 'start' || message.command === 'startOverview') && isDisplayMode(message.displayMode)) {
          if (siteDisabled) return Promise.resolve(idle);
          const mode = message.command === 'startOverview' ? 'overview' : 'full';
          if (mode === 'overview' && suppressedOverviewRoute === pageRouteKey(location.href)) {
            return Promise.resolve(session?.getStatus() ?? idle);
          }
          if (mode === 'full' && sessionMode === 'full' && session?.getStatus().state === 'stopped') {
            session.resume();
          } else if (!session || session.getStatus().state === 'idle'
            || (mode === 'full' && sessionMode === 'overview')) {
            clear();
            session = startPageSession(document, message.displayMode, mode);
            sessionMode = mode;
          }
          return Promise.resolve({ ...session.getStatus(), mode: sessionMode });
        }
        return;
      }
      if (siteDisabled || !import.meta.env.DEV || message?.type !== 'page-translation:preview') return;
      if (session && session.getStatus().state !== 'idle') return Promise.resolve({ ok: true });
      const copy = message.copy as PreviewCopy | undefined;
      if (!copy?.queued || !copy.viewport || !copy.prefetch || !copy.segmentStatus || !copy.segmentFilterReasons
        || !copy.batchPreview || !copy.batchSegments || !copy.batchTokens || !copy.batchPending || !copy.batchTriggers
        || !copy.batchTrial || !copy.rendering || !copy.eligibility) return;
      dispose?.();

      const start = performance.now();
      const dom = detectDomDisplay(document);
      const domMs = performance.now() - start;
      dispose = renderScopePreview(document, {
        dom,
        domMs,
        startQueue: update => previewViewportQueue(document, dom, update),
        trialBatch: trialPageBatch,
        copy,
      });
      return Promise.resolve({ ok: true });
    };

    browser.runtime.onMessage.addListener(onMessage);
    window.addEventListener('pagehide', clear);
    window.addEventListener('pageshow', resume);
    ctx.onInvalidated(() => {
      browser.runtime.onMessage.removeListener(onMessage);
      window.removeEventListener('pagehide', clear);
      window.removeEventListener('pageshow', resume);
      clear();
    });
  },
});
