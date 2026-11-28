/**
 * 划词翻译
 */
import { createApp, h, nextTick, reactive, type App } from 'vue';
import { browser } from 'wxt/browser';
import { defineContentScript } from 'wxt/utils/define-content-script';
import { createShadowRootUi } from 'wxt/utils/content-script-ui/shadow-root';
import SelectionTranslation from '@/features/selection/SelectionTranslation.vue';
import TranslationTrigger from '@/shared/TranslationTrigger.vue';
import { getTranslationTriggerPosition } from '@/shared/translation-trigger-position';
import {
  buildSelectionTranslationRequest,
  extractContextAroundRange,
  normalizeSelectionText,
  validateSelectionText,
} from '@/features/selection/context';
import { shouldHideSelection } from '@/features/selection/same-language';
import { i18n, initializeContentI18n } from '@/i18n';
import { isSupportedPageUrl } from '@/shared/page-support';
import { isModelProviderId, type ModelProviderId } from '@/services/settings';
import { isTranslationLanguage, type TranslationLanguageCode } from '@/shared/languages';
import type {
  SelectionTranslationEvent,
  SelectionTranslationRequest,
  SelectionTranslationResult,
  SelectionTranslationStatus,
} from '@/shared/selection-translation';

export default defineContentScript({
  matches: ['http://*/*', 'https://*/*'],
  allFrames: true,
  runAt: 'document_end',
  cssInjectionMode: 'manual',
  main(ctx) {
    if (!isSupportedPageUrl(new URL(window.location.href))) return;
    const state = reactive({ visible: false, text: '', pinned: false, session: 0 });
    const engine = reactive<{ providerId?: ModelProviderId; name: string }>({ name: '' });
    const trigger = reactive({ visible: false, x: 0, y: 0, error: false });
    const translation = reactive<{
      status: SelectionTranslationStatus;
      result: SelectionTranslationResult;
      error: string;
    }>({
      status: 'loading',
      result: { translation: '', contextMeaning: '', sentenceTranslation: '' },
      error: '',
    });
    let selected: { text: string; range: Range } | undefined;
    let contextMenuSelection: { text: string; range: Range; capturedAt: number } | undefined;
    let currentRequest: SelectionTranslationRequest | undefined;
    let translationPort: ReturnType<typeof browser.runtime.connect> | undefined;
    let triggerEnabled = false;
    let siteDisabled = false;
    let selectionTarget: TranslationLanguageCode | undefined;
    let selectionRevision = 0;
    let settingsRevision = 0;
    let messagesLoaded = false;
    let touchSelection = window.matchMedia('(hover: none)').matches;
    let touchTimer: ReturnType<typeof setTimeout> | undefined;
    let panel: HTMLDivElement | undefined;
    let host: HTMLElement | undefined;
    let initializeTask: Promise<void> | undefined;
    let resizeObserver: ResizeObserver | undefined;
    let anchor: { x: number; y: number } | undefined;

    function invalidateTrigger() {
      clearTimeout(touchTimer);
      selectionRevision++;
      trigger.visible = false;
      trigger.error = false;
    }

    function hideTrigger() {
      invalidateTrigger();
      selected = undefined;
    }

    function isCurrentSelection(snapshot: { text: string; range: Range }) {
      const current = window.getSelection();
      const range = current?.rangeCount ? current.getRangeAt(0) : undefined;
      return !!range && current?.toString().trim() === snapshot.text
        && range.startContainer === snapshot.range.startContainer && range.startOffset === snapshot.range.startOffset
        && range.endContainer === snapshot.range.endContainer && range.endOffset === snapshot.range.endOffset;
    }

    function cancelTranslation() {
      const port = translationPort;
      translationPort = undefined;
      port?.disconnect();
    }

    function resetTranslation(status: SelectionTranslationStatus = 'loading') {
      translation.status = status;
      translation.error = '';
      translation.result = { translation: '', contextMeaning: '', sentenceTranslation: '' };
    }

    function startTranslation(request: SelectionTranslationRequest) {
      if (siteDisabled) return;
      cancelTranslation();
      currentRequest = request;
      resetTranslation();
      const port = browser.runtime.connect({ name: 'selection-translation' });
      translationPort = port;
      port.onMessage.addListener((event: SelectionTranslationEvent) => {
        if (translationPort !== port) return;
        if (event.type === 'preview') {
          Object.assign(translation.result, event.result);
        } else if (event.type === 'completed') {
          translation.result = event.result;
          translation.status = 'success';
          translationPort = undefined;
          port.disconnect();
        } else if (event.type === 'failed') {
          translation.result = { translation: '', contextMeaning: '', sentenceTranslation: '' };
          translation.status = 'error';
          translation.error = event.error;
          translationPort = undefined;
          port.disconnect();
        }
      });
      port.onDisconnect.addListener(() => {
        if (translationPort !== port) return;
        translationPort = undefined;
        if (translation.status === 'loading') {
          translation.status = 'error';
          translation.error = 'network';
        }
      });
      port.postMessage(request);
    }

    function retryTranslation() {
      if (currentRequest) startTranslation(currentRequest);
    }

    function changeTranslationTarget(target: TranslationLanguageCode) {
      if (!currentRequest) return;
      selectionTarget = target;
      startTranslation({ ...currentRequest, targetLanguage: target });
    }

    function close() {
      cancelTranslation();
      state.visible = false;
      state.pinned = false;
      if (panel) panel.hidden = true;
    }

    function place() {
      if (!panel || !state.visible) return;
      const { width, height } = panel.getBoundingClientRect();
      const maxLeft = Math.max(12, window.innerWidth - width - 12);
      const maxTop = Math.max(12, window.innerHeight - height - 12);
      const x = anchor?.x ?? (window.innerWidth - width) / 2;
      const y = anchor?.y ?? (window.innerHeight - height) / 2;
      panel.style.left = `${Math.max(12, Math.min(x, maxLeft))}px`;
      panel.style.top = `${Math.max(12, Math.min(y, maxTop))}px`;
    }

    function getSelectionAnchor(text: string, savedRange?: Range) {
      const selection = window.getSelection();
      const range = savedRange ?? (selection?.rangeCount && selection.toString().trim() === text ? selection.getRangeAt(0) : undefined);
      if (!range) return undefined;
      const rect = range.getBoundingClientRect();
      return rect.width || rect.height ? { x: rect.left, y: rect.bottom + 8 } : undefined;
    }

    function drag(delta: { x: number; y: number }) {
      if (!panel || !state.visible) return;
      const rect = panel.getBoundingClientRect();
      anchor = { x: rect.left + delta.x, y: rect.top + delta.y };
      place();
      const placed = panel.getBoundingClientRect();
      anchor = { x: placed.left, y: placed.top };
    }

    async function initialize() {
      // 按需引入样式
      const response = await fetch(new URL('content-scripts/selection.css', browser.runtime.getURL('/')).href);
      if (!response.ok) throw new Error('Selection styles unavailable');
      const css = (await response.text()).replaceAll(':root', ':host');
      if (ctx.isInvalid) throw new Error('Extension context invalidated');
      const ui = await createShadowRootUi(ctx, {
        name: 'wuji-selection',
        position: 'inline',
        anchor: document.body ?? document.documentElement,
        css: `${css}\n:host { position: fixed !important; top: 0 !important; left: 0 !important; width: 0 !important; height: 0 !important; z-index: 2147483647 !important; }`,
        onMount(container, _shadow, shadowHost) {
          host = shadowHost;
          panel = document.createElement('div');
          panel.style.position = 'fixed';
          panel.hidden = true;
          container.append(panel);
          const triggerContainer = document.createElement('div');
          container.append(triggerContainer);
          const triggerApp = createApp({
            render: () => trigger.visible ? h(TranslationTrigger, {
              x: trigger.x,
              y: trigger.y,
              label: i18n.global.t('selectionTriggerTranslate'),
              ariaLabel: i18n.global.t('selectionTitle'),
              errorText: trigger.error ? i18n.global.t('selectionOpenFailed') : undefined,
              onTranslate: () => { void translateSelection(); },
            }) : null,
          });
          triggerApp.use(i18n).mount(triggerContainer);
          const app = createApp({
            render: () => state.visible ? h(SelectionTranslation, {
              key: state.session,
              embedded: true,
              portalContainer: panel,
              sourceText: state.text,
              translatedText: translation.result.translation,
              contextMeaning: translation.result.contextMeaning,
              contextSentence: currentRequest?.selection.mode === 'lookup'
                ? currentRequest.context.sentence : '',
              contextSelectionStart: currentRequest?.selection.mode === 'lookup'
                ? currentRequest.context.selectionStart : undefined,
              contextSelectionEnd: currentRequest?.selection.mode === 'lookup'
                ? currentRequest.context.selectionEnd : undefined,
              contextTranslation: translation.result.sentenceTranslation,
              selectionMode: currentRequest?.selection.mode ?? 'translate',
              translationStatus: translation.status,
              translationError: translation.error,
              modelProvider: engine.providerId,
              modelName: engine.name,
              onClose: close,
              onDrag: drag,
              onRetry: retryTranslation,
              onTargetChange: changeTranslationTarget,
              'onUpdate:pinned': (value: boolean) => { state.pinned = value; },
            }) : null,
          });
          app.use(i18n).mount(panel);
          resizeObserver = new ResizeObserver(place);
          resizeObserver.observe(panel);
          ctx.addEventListener(container, 'keydown', (event: Event) => {
            const keyEvent = event as KeyboardEvent;
            const inPicker = event.composedPath().some(node => node instanceof Element
              && node.classList.contains('translation-picker'));
            if (keyEvent.key === 'Escape' && !event.defaultPrevented && !inPicker) {
              keyEvent.preventDefault();
              close();
            }
          });
          return { app, triggerApp };
        },
        onRemove(apps: { app: App; triggerApp: App } | undefined) {
          cancelTranslation();
          apps?.app.unmount();
          apps?.triggerApp.unmount();
          resizeObserver?.disconnect();
          panel = undefined;
          host = undefined;
          state.visible = false;
          hideTrigger();
        },
      });
      ui.mount();
    }

    async function ensureUi() {
      initializeTask ??= initialize().catch(error => {
        initializeTask = undefined;
        throw error;
      });
      await initializeTask;
      if (ctx.isInvalid || !panel) throw new Error('Extension context invalidated');
      if (host && !host.isConnected) (document.body ?? document.documentElement).append(host);
    }

    async function open(text: string, savedRange?: Range) {
      if (siteDisabled) return { ok: false };
      const keepPosition = state.visible && state.pinned;
      const nextAnchor = getSelectionAnchor(text, savedRange);
      const settings = await browser.runtime.sendMessage({ type: 'selection:settings', includeMessages: !messagesLoaded });
      if (!settings?.ok) throw new Error('Selection settings unavailable');
      if (settings.siteDisabled === true) return { ok: false };
      engine.providerId = isModelProviderId(settings.engine?.providerId) ? settings.engine.providerId : undefined;
      engine.name = typeof settings.engine?.name === 'string' ? settings.engine.name : '';
      const target = isTranslationLanguage(settings.settings?.target) ? settings.settings.target : undefined;
      initializeContentI18n(settings.interfaceLanguage, settings.messages);
      if (settings.messages) messagesLoaded = true;
      await ensureUi();
      if (siteDisabled) return { ok: false };
      if (!panel) throw new Error('Selection popup unavailable');
      if (!keepPosition) {
        anchor = nextAnchor;
        state.pinned = false;
        state.session++;
      }
      state.text = text;
      state.visible = true;
      panel.hidden = false;
      const textStatus = validateSelectionText(text);
      if (textStatus === 'valid' && target) {
        startTranslation(buildSelectionTranslationRequest(text, target, savedRange));
      } else {
        cancelTranslation();
        currentRequest = undefined;
        resetTranslation('error');
        translation.error = textStatus === 'too-long' ? 'too-long' : 'invalid-selection';
      }
      await nextTick();
      if (!keepPosition) place();
      return { ok: true };
    }

    async function translateSelection() {
      const snapshot = selected;
      if (!snapshot || !triggerEnabled) return;
      hideTrigger();
      const revision = selectionRevision;
      try {
        await open(snapshot.text, snapshot.range);
      } catch {
        if (ctx.isInvalid || !triggerEnabled || revision !== selectionRevision) return;
        selected = snapshot;
        trigger.visible = true;
        trigger.error = true;
      }
    }

    function isEditable(node: Node | null) {
      const element = node instanceof Element ? node : node?.parentElement;
      return !!element?.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"], [role="combobox"], .monaco-editor, .CodeMirror, .cm-editor, .ProseMirror');
    }

    function captureContextMenuSelection(event: Event) {
      if (host && event.composedPath().includes(host)) return;
      const selection = window.getSelection();
      const text = normalizeSelectionText(selection?.toString() ?? '');
      if (!selection?.rangeCount || !text
        || isEditable(selection.anchorNode) || isEditable(selection.focusNode)) {
        contextMenuSelection = undefined;
        return;
      }
      const range = selection.getRangeAt(0).cloneRange();
      contextMenuSelection = { text, range, capturedAt: Date.now() };
    }

    function getWordContext(range: Range, text: string, target: TranslationLanguageCode | undefined): string {
      if (target !== 'en' || text.length > 40) return '';
      const context = extractContextAroundRange(range).sentence;
      return context.length <= 500 ? context : '';
    }

    async function readSelection(event: Event) {
      if (host && event.composedPath().includes(host)) return;
      if (event instanceof MouseEvent && event.button !== 0) return;
      if (event instanceof KeyboardEvent && !['Shift', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
      hideTrigger();
      if (!triggerEnabled || document.fullscreenElement || isEditable(document.activeElement)) return;
      const selection = window.getSelection();
      const text = selection?.toString().trim();
      if (!selection?.rangeCount || !text || isEditable(selection.anchorNode) || isEditable(selection.focusNode)) return;
      const root = selection.anchorNode?.getRootNode();
      if (root instanceof ShadowRoot && root.host === host) return;
      const range = selection.getRangeAt(0).cloneRange();
      const rects = Array.from(range.getClientRects()).filter(rect => rect.width > 0 && rect.height > 0);
      const reversed = selection.focusNode === range.startContainer && selection.focusOffset === range.startOffset;
      const rect = reversed ? rects[0] : rects.at(-1);
      if (!rect || rect.bottom < 0 || rect.top > window.innerHeight) return;
      selected = { text, range };
      const revision = selectionRevision;
      const target = selectionTarget;
      try {
        const hide = await shouldHideSelection(text, target, getWordContext(range, text, target));
        if (!triggerEnabled || revision !== selectionRevision || ctx.isInvalid || target !== selectionTarget || hide) return;
        await ensureUi();
        if (!triggerEnabled || revision !== selectionRevision || ctx.isInvalid) return;
        const { x, y } = getTranslationTriggerPosition(rect, reversed);
        trigger.x = x;
        trigger.y = y;
        selected = { text, range };
        trigger.visible = true;
      } catch {
        // 初始化失败不干扰选区
      }
    }

    const onSelection = (event: MouseEvent | KeyboardEvent) => { void readSelection(event); };
    const onSelectionChange = () => {
      if (selected && !isCurrentSelection(selected)) hideTrigger();
      if (touchSelection) {
        clearTimeout(touchTimer);
        touchTimer = setTimeout(() => { void readSelection(new Event('selectionchange')); }, 150);
      }
    };
    const onFullscreen = () => { if (document.fullscreenElement) hideTrigger(); };
    function setTriggerEnabled(enabled: boolean) {
      if (!enabled) hideTrigger();
      if (enabled === triggerEnabled) return;
      triggerEnabled = enabled;
      if (enabled) {
        document.addEventListener('mouseup', onSelection, true);
        document.addEventListener('keyup', onSelection, true);
        document.addEventListener('selectionchange', onSelectionChange);
        document.addEventListener('scroll', hideTrigger, true);
        document.addEventListener('fullscreenchange', onFullscreen);
      } else {
        document.removeEventListener('mouseup', onSelection, true);
        document.removeEventListener('keyup', onSelection, true);
        document.removeEventListener('selectionchange', onSelectionChange);
        document.removeEventListener('scroll', hideTrigger, true);
        document.removeEventListener('fullscreenchange', onFullscreen);
      }
    }

    async function refreshTriggerSettings() {
      const revision = ++settingsRevision;
      const snapshot = selected;
      invalidateTrigger();
      const selectionVersion = selectionRevision;
      try {
        const response = await browser.runtime.sendMessage({ type: 'selection:settings', includeMessages: !messagesLoaded });
        if (ctx.isInvalid || revision !== settingsRevision) return;
        if (!response?.ok) throw new Error('Selection settings unavailable');
        siteDisabled = response.siteDisabled === true;
        if (siteDisabled) {
          setTriggerEnabled(false);
          contextMenuSelection = undefined;
          currentRequest = undefined;
          close();
          return;
        }
        initializeContentI18n(response.interfaceLanguage, response.messages);
        if (response.messages) messagesLoaded = true;
        selectionTarget = isTranslationLanguage(response.settings?.target) ? response.settings.target : undefined;
        setTriggerEnabled(response.selectionEnabled === true);
        if (triggerEnabled && snapshot && selectionVersion === selectionRevision && isCurrentSelection(snapshot)) {
          await readSelection(new Event('settingschange'));
        }
      } catch {
        if (revision === settingsRevision) setTriggerEnabled(false);
      }
    }

    const onMessage: Parameters<typeof browser.runtime.onMessage.addListener>[0] = (message, sender) => {
      if (sender.id !== browser.runtime.id || !message || typeof message !== 'object') return undefined;
      if (message.type === 'selection:ping') return Promise.resolve({ ok: true });
      if (message.type === 'selection:refresh') return refreshTriggerSettings().then(() => ({ ok: true }));
      if (message.type === 'selection:open' && typeof message.text === 'string' && message.text.trim()) {
        const text = normalizeSelectionText(message.text);
        const savedRange = contextMenuSelection
          && Date.now() - contextMenuSelection.capturedAt <= 30_000
          && contextMenuSelection.text === text
          ? contextMenuSelection.range.cloneRange()
          : undefined;
        contextMenuSelection = undefined;
        hideTrigger();
        return open(text, savedRange).catch(() => ({ ok: false }));
      }
      return undefined;
    };
    browser.runtime.onMessage.addListener(onMessage);
    ctx.onInvalidated(() => {
      cancelTranslation();
      settingsRevision++;
      setTriggerEnabled(false);
      browser.runtime.onMessage.removeListener(onMessage);
    });
    ctx.addEventListener(document, 'contextmenu', captureContextMenuSelection, true);
    ctx.addEventListener(document, 'pointerdown', event => {
      touchSelection = event.pointerType === 'touch';
      if (!host || !event.composedPath().includes(host)) hideTrigger();
      if (state.visible && !state.pinned && host && !event.composedPath().includes(host)) close();
    });
    ctx.addEventListener(document, 'keydown', event => {
      if (event.key === 'Escape') hideTrigger();
      if (event.key === 'Escape' && state.visible && !event.defaultPrevented
        && (!host || !event.composedPath().includes(host))) close();
    });
    ctx.addEventListener(window, 'resize', () => { hideTrigger(); place(); });
    ctx.addEventListener(window, 'pagehide', () => {
      contextMenuSelection = undefined;
      hideTrigger();
      cancelTranslation();
    });
    ctx.addEventListener(window, 'pageshow', () => { void refreshTriggerSettings(); });
    void refreshTriggerSettings();
  },
});
