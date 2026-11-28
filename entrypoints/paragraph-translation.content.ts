import { createApp, h, nextTick, ref, watch } from 'vue';
import { browser } from 'wxt/browser';
import { defineContentScript } from 'wxt/utils/define-content-script';
import { createShadowRootUi } from 'wxt/utils/content-script-ui/shadow-root';
import '@/assets/styles/theme.css';
import { createParagraphSession, createParagraphTranslations } from '@/features/paragraph-translation/paragraph-session';
import { i18n, initializeContentI18n } from '@/i18n';
import { isTranslationLanguage, type TranslationLanguageCode } from '@/shared/languages';
import { pageRouteKey, pageSessionCommand, paragraphFullPageState } from '@/shared/page-batch';
import { isSupportedPageUrl } from '@/shared/page-support';
import TranslationTrigger from '@/shared/TranslationTrigger.vue';

export default defineContentScript({
  matches: ['http://*/*', 'https://*/*'],
  runAt: 'document_end',
  cssInjectionMode: 'ui',
  async main(ctx) {
    if (!isSupportedPageUrl(new URL(location.href))) return;
    let target: TranslationLanguageCode | undefined;
    let hintSeen = false;
    const hintVisible = ref(false);
    const translations = createParagraphTranslations(() => ({
      label: i18n.global.t('paragraphTranslationLabel'),
      loading: i18n.global.t('paragraphTranslationLoading'),
      failed: i18n.global.t('paragraphTranslationFailed'),
      authFailed: i18n.global.t('translationAuthFailed'),
      collapse: i18n.global.t('selectionCollapse'),
      retry: i18n.global.t('retry'),
    }));
    const session = createParagraphSession(paragraph => {
      if (target) translations.activate(paragraph, target);
    });
    let settingsRevision = 0;
    let touchStart: { id: number; x: number; y: number } | undefined;
    const ui = await createShadowRootUi(ctx, {
      name: 'wuji-paragraph-trigger',
      position: 'inline',
      anchor: document.body,
      css: `:host { position: fixed !important; inset: 0 auto auto 0 !important; width: 0 !important; height: 0 !important; z-index: 2147483646 !important; }
        .paragraph-hint { position:fixed; box-sizing:border-box; width:max-content;
          display:flex; align-items:center; gap:6px; padding:3px 6px 3px 8px; border:1px solid #555;
          border-radius:6px; background:#202124; color:#fff; font:12px/1.4 var(--font-family); }
        .paragraph-hint span { overflow-wrap:anywhere; }
        .paragraph-hint button { flex:none; width:18px; height:18px; padding:0; border:0; border-radius:50%;
          font:inherit; color:inherit; background:transparent; cursor:pointer; }
        .paragraph-hint button:hover, .paragraph-hint button:focus-visible { background:#47484b; }`,
      onMount: container => {
        const app = createApp({
          render: () => {
            const trigger = session.trigger.value;
            if (!trigger) return null;
            const hintWidth = Math.min(215, Math.max(1, window.innerWidth - 54));
            const x = hintVisible.value ? Math.max(18, Math.min(trigger.x, window.innerWidth - hintWidth - 29)) : trigger.x;
            return [h(TranslationTrigger, {
              x,
              y: trigger.y,
              label: i18n.global.t('selectionTriggerTranslate'),
              ariaLabel: i18n.global.t('paragraphTriggerLabel'),
              forceExpanded: hintVisible.value,
              onFocus: session.keepVisible,
              onTranslate: () => { hintVisible.value = false; session.activate(); },
            }), hintVisible.value ? h('div', { class: 'paragraph-hint', role: 'status', style: {
              left: `${x + 21}px`, maxWidth: `${hintWidth}px`,
              top: `${Math.max(4, trigger.y - (trigger.y + 36 > window.innerHeight ? 23 : 3))}px`,
            } }, [h('span', i18n.global.t('paragraphFirstHint')), h('button', {
              type: 'button', 'aria-label': i18n.global.t('dismissParagraphHint'), onClick: () => { hintVisible.value = false; },
            }, '×')]) : null];
          },
        });
        app.mount(container);
        return app;
      },
      onRemove: app => app?.unmount(),
    });
    if (ctx.isInvalid) { session.dispose(); translations.dispose(); return; }
    ui.shadowHost.setAttribute('data-wuji-paragraph-translation', '');
    ui.mount();

    function hintMessage(action: string, token?: string) {
      return browser.runtime.sendMessage({ type: 'paragraph:hint', action, token }).catch(() => undefined);
    }

    const stopHintWatch = watch(session.trigger, (trigger, _, onCleanup) => {
      if (!trigger) { hintVisible.value = false; return; }
      if (hintVisible.value) return;
      if (hintSeen || trigger?.enteredAt === undefined || !target) return;
      let current = true;
      const timer = setTimeout(async () => {
        const claim = await hintMessage('claim');
        if (claim?.seen) hintSeen = true;
        if (!claim?.token) return;
        if (!current || session.trigger.value !== trigger || !target || document.hidden || ctx.isInvalid) {
          void hintMessage('release', claim.token);
          return;
        }
        hintVisible.value = true;
        await nextTick();
        if (hintVisible.value && !document.hidden && !ctx.isInvalid) {
          hintSeen = true;
          void hintMessage('shown', claim.token);
        } else void hintMessage('release', claim.token);
      }, Math.max(0, 800 - (performance.now() - trigger.enteredAt)));
      onCleanup(() => { current = false; clearTimeout(timer); });
    });

    async function refreshSettings() {
      const revision = ++settingsRevision;
      clearPage();
      target = undefined;
      const settings = await browser.runtime.sendMessage({ type: 'paragraph:settings' }).catch(() => undefined);
      if (ctx.isInvalid || revision !== settingsRevision || !settings?.enabled
        || !isTranslationLanguage(settings.target)) return;
      initializeContentI18n(settings.interfaceLanguage, settings.messages);
      hintSeen ||= settings.hintSeen === true;
      target = settings.target;
    }

    function pointAt(event: PointerEvent, delay?: number) {
      if (hintVisible.value || event.composedPath().includes(ui.shadowHost)) {
        session.keepVisible();
        return;
      }
      if (!target || window.getSelection()?.isCollapsed === false) {
        session.clear();
        return;
      }
      session.pointAt(event.clientX, event.clientY, target, delay);
    }

    ctx.addEventListener(document, 'pointermove', event => {
      if (event.pointerType !== 'touch' && !event.buttons) pointAt(event);
    }, { passive: true });
    ctx.addEventListener(document, 'pointerdown', event => {
      if (hintVisible.value || event.composedPath().includes(ui.shadowHost)) return;
      session.clear();
      touchStart = event.pointerType === 'touch' ? { id: event.pointerId, x: event.clientX, y: event.clientY } : undefined;
    }, { passive: true });
    ctx.addEventListener(document, 'pointerup', event => {
      const start = touchStart;
      touchStart = undefined;
      if (start?.id !== event.pointerId || Math.hypot(event.clientX - start.x, event.clientY - start.y) > 8) return;
      if (event.target instanceof Element && event.target.closest('a, button, input, select, textarea, [role="button"], [contenteditable]')) return;
      pointAt(event, 0);
    }, { passive: true });
    ctx.addEventListener(document, 'pointercancel', () => { touchStart = undefined; });
    ctx.addEventListener(document, 'pointerout', event => {
      if (event.pointerType !== 'touch' && !event.relatedTarget && !hintVisible.value) session.clear();
    });
    ctx.addEventListener(document, 'selectionchange', () => {
      if (window.getSelection()?.isCollapsed === false && !hintVisible.value) session.clear();
    });
    function handleViewportChange() {
      if (hintVisible.value) session.reposition();
      else session.clear();
    }
    ctx.addEventListener(document, 'scroll', handleViewportChange, { capture: true, passive: true });
    ctx.addEventListener(document, 'visibilitychange', () => { if (document.hidden && !hintVisible.value) session.clear(); });
    ctx.addEventListener(document, 'keydown', event => { if (event.key === 'Escape' && !hintVisible.value) session.clear(); });
    ctx.addEventListener(window, 'resize', handleViewportChange);
    function clearPage() { hintVisible.value = false; session.clear(); translations.clear(); }
    ctx.addEventListener(window, 'pagehide', clearPage);
    ctx.addEventListener(window, 'pageshow', () => { void refreshSettings(); });
    const onMessage: Parameters<typeof browser.runtime.onMessage.addListener>[0] = (message, sender) => {
      if (sender.id !== browser.runtime.id) return;
      if (message?.type === 'selection:refresh' || message?.type === 'paragraph:refresh') void refreshSettings();
      if (message?.type === 'paragraph:invalidate') clearPage();
      if (message?.type === paragraphFullPageState && typeof message.url === 'string'
        && pageRouteKey(message.url) === pageRouteKey(location.href)) {
        if (message.paused === true) clearPage();
      }
      if (message?.type === pageSessionCommand && message.command === 'routeChanged') void refreshSettings();
    };
    browser.runtime.onMessage.addListener(onMessage);
    ctx.onInvalidated(() => {
      settingsRevision++;
      stopHintWatch();
      hintVisible.value = false;
      session.dispose();
      translations.dispose();
      browser.runtime.onMessage.removeListener(onMessage);
    });
    await refreshSettings();
  },
});
