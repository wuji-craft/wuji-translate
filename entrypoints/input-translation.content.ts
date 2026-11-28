import { createApp, h, ref, shallowReactive } from 'vue';
import { browser } from 'wxt/browser';
import { defineContentScript } from 'wxt/utils/define-content-script';
import { createShadowRootUi } from 'wxt/utils/content-script-ui/shadow-root';
import '@/assets/styles/theme.css';
import InputTranslationFeedback from '@/features/input-translation/InputTranslationFeedback.vue';
import { i18n, initializeContentI18n } from '@/i18n';
import { isSupportedPageUrl } from '@/shared/page-support';
import {
  inputTranslationFocus, inputTranslationLimit, inputTranslationRefresh, inputTranslationSettingsMessage,
  inputTranslationWebPort, type InputTranslationEvent, type InputTranslationSettings,
} from '@/shared/input-translation';

export default defineContentScript({
  matches: ['http://*/*', 'https://*/*'],
  allFrames: true,
  runAt: 'document_end',
  cssInjectionMode: 'ui',
  async main(ctx) {
    if (!isSupportedPageUrl(new URL(location.href))) return;
    type Field = HTMLInputElement | HTMLTextAreaElement;
    type Session = { target: Field; snapshot: string; original: string; url: string; translation?: string };
    const state = shallowReactive<{ target?: Field; pending: boolean; message: string; open: boolean; canUndo: boolean; id: number }>({ pending: false, message: '', open: false, canUndo: false, id: 0 });
    const hint = shallowReactive<{ target?: Field; open: boolean }>({ open: false });
    let hintSeen = false;
    let modelReady = false;
    let composing = false;
    let hintRevision = 0;
    let hintCloseTimer: ReturnType<typeof setTimeout> | undefined;
    let hintCandidate: { field: Field; value: string; changedAt: number; changed: boolean } | undefined;
    let hintAttempt: number | undefined;
    let hintRetryAt = 0;
    let hintRetries = 0;
    let hintMonitor: ReturnType<typeof setInterval> | undefined;
    let hintLease: { token: string; expires: number } | undefined;
    const portal = ref<HTMLElement>();
    let settings: InputTranslationSettings | undefined;
    let enabled = false;
    let settingsRevision = 0;
    let session: Session | undefined;
    let connection: ReturnType<typeof browser.runtime.connect> | undefined;
    let requestTimer: ReturnType<typeof setTimeout> | undefined;
    let feedbackTimer: ReturnType<typeof setTimeout> | undefined;
    let monitor: ReturnType<typeof setInterval> | undefined;
    let writing = false;
    let counter: { target: Field; count: number; time: number; caret: number; inserted: number } | undefined;
    let ui: Awaited<ReturnType<typeof createShadowRootUi>> | undefined;
    let uiTask: Promise<void> | undefined;

    function hintMessage(action: 'claim' | 'shown' | 'release', token?: string) {
      return browser.runtime.sendMessage({ type: 'input-translation:hint', action, token }).catch(() => undefined);
    }
    function invalidateHintAttempt() {
      hintRevision++;
      hintAttempt = undefined;
      const lease = hintLease;
      hintLease = undefined;
      if (lease) void hintMessage('release', lease.token);
    }
    function hideHint(force = false) {
      if (hint.open && !force) return;
      invalidateHintAttempt();
      if (!force) return;
      clearTimeout(hintCloseTimer);
      clearInterval(hintMonitor);
      hintMonitor = undefined;
      hintCandidate = undefined;
      hint.open = false;
      hint.target = undefined;
    }
    function hintEligible(field: Field) {
      return !ctx.isInvalid && modelReady && enabled && !composing && !session
        && !state.pending && !state.open && !document.hidden && document.hasFocus()
        && supported(field) && (focusedField() === field || (hint.open && document.activeElement === ui?.shadowHost))
        && !!field.value.trim() && field.value.length <= inputTranslationLimit;
    }
    function triggerDescription() {
      const trigger = settings?.trigger;
      if (!trigger || trigger.type === 'triple-space') return i18n.global.t('inputTranslationHintSpace');
      return [trigger.ctrl && 'Ctrl', trigger.alt && 'Alt / Option', trigger.shift && 'Shift', trigger.meta && 'Command / Win',
        trigger.code === 'Space' ? i18n.global.t('inputTranslationSpace') : trigger.code.replace(/Key|Digit/, '')].filter(Boolean).join(' + ');
    }
    function hintCopy() {
      const language = i18n.global.t(`translationLanguage_${settings!.target.replaceAll('-', '_')}`);
      return i18n.global.t(settings!.trigger.type === 'triple-space' ? 'inputTranslationFirstHint' : 'inputTranslationFirstHintShortcut',
        { language, shortcut: triggerDescription() });
    }
    async function showFirstHint(field: Field, revision: number) {
      const current = () => revision === hintRevision && !hintSeen && !hint.open && hintEligible(field);
      const claim = await hintMessage('claim');
      if (claim?.seen) hintSeen = true;
      if (!claim?.token || typeof claim.token !== 'string' || typeof claim.expires !== 'number') return;
      if (!current()) { void hintMessage('release', claim.token); return; }
      hintLease = { token: claim.token, expires: claim.expires };
      try { await ensureUi(field, current); }
      catch { if (revision === hintRevision) invalidateHintAttempt(); return; }
      if (!current() || claim.expires <= Date.now()) {
        if (revision === hintRevision) invalidateHintAttempt();
        return;
      }
      hint.target = field;
      hint.open = true;
      clearInterval(hintMonitor);
      hintMonitor = undefined;
      hintCloseTimer = setTimeout(() => hideHint(true), 5000);
    }
    function observeHintField(field: Field, edited = false) {
      if (hintSeen || hint.open || ctx.isInvalid || !supported(field)) return;
      if (hintCandidate?.field !== field) {
        invalidateHintAttempt();
        hintCandidate = { field, value: field.value, changedAt: Date.now(), changed: edited };
        hintRetries = 0;
      } else if (hintCandidate.value !== field.value) {
        invalidateHintAttempt();
        hintCandidate.value = field.value;
        hintCandidate.changedAt = Date.now();
        hintCandidate.changed = true;
        hintRetries = 0;
      } else if (edited && !hintCandidate.changed) {
        hintCandidate.changed = true;
        hintCandidate.changedAt = Date.now();
      }
      if (!hintMonitor) hintMonitor = setInterval(checkHintCandidate, 100);
    }
    function checkHintCandidate() {
      const candidate = hintCandidate;
      if (hintSeen || hint.open || ctx.isInvalid || !candidate || !supported(candidate.field)) {
        clearInterval(hintMonitor);
        hintMonitor = undefined;
        if (!hint.open) invalidateHintAttempt();
        return;
      }
      if (candidate.value !== candidate.field.value) {
        observeHintField(candidate.field);
        return;
      }
      if (!candidate.changed || Date.now() - candidate.changedAt < 1000 || !hintEligible(candidate.field)
        || hintAttempt !== undefined || hintRetries >= 5 || Date.now() < hintRetryAt) return;
      const revision = hintRevision;
      hintAttempt = revision;
      hintRetries++;
      hintRetryAt = Date.now() + 1000;
      void showFirstHint(candidate.field, revision).finally(() => {
        if (hintAttempt === revision) hintAttempt = undefined;
      });
    }
    function scheduleHint(field: Field, compositionEnded = false) {
      observeHintField(field, true);
      if (compositionEnded && !hint.open && hintCandidate?.field === field) hintCandidate.changedAt = Date.now();
    }
    async function hintShown() {
      const lease = hintLease;
      if (!hint.open) return;
      clearTimeout(hintCloseTimer);
      hintCloseTimer = setTimeout(() => hideHint(true), 5000);
      // 展示后的操作不缩短时长
      if (!lease || lease.expires <= Date.now()) return;
      const result = await hintMessage('shown', lease.token);
      if (result?.ok || result?.seen) hintSeen = true;
      if (hintLease === lease) hintLease = undefined;
    }
    async function openHintSettings() {
      await browser.runtime.sendMessage({ type: 'input-translation:open-settings' }).catch(() => undefined);
    }
    function resetCounter() { counter = undefined; }
    function ownEvent(event: Event) { return !!ui && event.composedPath().includes(ui.shadowHost); }
    function eventField(event: Event): Field | undefined {
      return event.composedPath().find((node): node is Field => node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement);
    }
    function focusedField(): Element | null {
      let element = document.activeElement;
      while (element?.shadowRoot?.activeElement) element = element.shadowRoot.activeElement;
      return element;
    }
    function hasFocus(current: Session) {
      return document.hasFocus() && (focusedField() === current.target || document.activeElement === ui?.shadowHost);
    }
    function supported(field: Field): boolean {
      if (!field.isConnected || field.readOnly || field.matches(':disabled')
        || field.closest('[hidden], [inert], [aria-hidden="true"], [aria-disabled="true"], [aria-readonly="true"]')
        || field.isContentEditable || !field.getClientRects().length) return false;
      if (typeof field.checkVisibility === 'function' && !field.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
      if (field instanceof HTMLInputElement && field.type !== 'text' && field.type !== 'search') return false;
      const style = getComputedStyle(field);
      if (style.visibility !== 'visible' || style.display === 'none' || style.opacity === '0') return false;
      for (let node: Element | null = field; node;) {
        if (node.tagName.toLowerCase().startsWith('wuji-') || node.hasAttribute('data-wuji-input-translation')
          || node.hasAttribute('hidden') || node.hasAttribute('inert') || node.getAttribute('aria-hidden') === 'true'
          || node.getAttribute('aria-disabled') === 'true' || node.getAttribute('aria-readonly') === 'true') return false;
        const parent: Element | null = node.parentElement;
        const root = node.getRootNode();
        node = parent ?? (root instanceof ShadowRoot ? root.host : null);
      }
      const autocomplete = (field.getAttribute('autocomplete') ?? '').toLowerCase().split(/\s+/u);
      if (autocomplete.some(token => /^(?:username|current-password|new-password|one-time-code|email|tel(?:-.+)?|url|cc-.+|transaction-.+|webauthn)$/u.test(token))) return false;
      const labels = Array.from(field.labels ?? []).map(label => label.textContent?.slice(0, 200) ?? '').join(' ');
      const metadata = [field.name, field.id, field.getAttribute('aria-label'), field.placeholder, labels]
        .filter(Boolean).join(' ').replace(/([a-z])([A-Z])/gu, '$1 $2').toLowerCase();
      return !/(?:账号|帐号|账户|密码|验证码|校验码|银行卡|信用卡|身份证|手机号|电子邮箱|邮箱)|(?:^|[\s_.:\-])(?:username|userid|login|account|password|passwd|passcode|otp|verification|captcha|cvv|cvc|cardnumber|card[\s_.:\-]*(?:number|no)|credit[\s_.:\-]*card|one[\s_.:\-]*time[\s_.:\-]*code|security[\s_.:\-]*code|email|phone|mobile)(?:$|[\s_.:\-])/u.test(metadata);
    }
    function valid(current: Session) {
      return session === current && enabled && location.href === current.url && supported(current.target)
        && hasFocus(current) && current.target.value === (current.translation ?? current.snapshot);
    }
    function cancel() {
      hideHint();
      session = undefined;
      state.pending = false;
      state.open = false;
      state.canUndo = false;
      state.target = undefined;
      state.message = '';
      clearTimeout(requestTimer);
      clearTimeout(feedbackTimer);
      clearInterval(monitor);
      const previous = connection;
      connection = undefined;
      previous?.disconnect();
    }
    function startMonitor() {
      clearInterval(monitor);
      monitor = setInterval(() => { if (session && !valid(session)) cancel(); }, 100);
    }
    function feedbackRoot(field: Field): HTMLElement {
      let node: Element | null = field;
      while (node) {
        if (node instanceof HTMLDialogElement && node.matches(':modal')) return node;
        const root = node.getRootNode();
        node = node.parentElement ?? (root instanceof ShadowRoot ? root.host : null);
      }
      return document.body;
    }
    async function ensureUi(field: Field, stillValid: () => boolean) {
      uiTask ??= (async () => {
        const created = await createShadowRootUi(ctx, {
          name: 'wuji-input-translation', position: 'inline', anchor: document.body,
          css: ':host{all:initial!important;position:fixed!important;inset:0 auto auto 0!important;width:0!important;height:0!important;z-index:2147483646!important;pointer-events:none!important}',
          onMount(container) {
            portal.value = container;
            const app = createApp({ render: () => h(InputTranslationFeedback, {
              anchor: state.target, pending: state.pending, open: state.open, feedbackId: state.id,
              message: state.message, canUndo: state.canUndo, portalContainer: portal.value,
              onUndo: undo, onDismiss: cancel,
              hintOpen: hint.open, hintAnchor: hint.target, hintMessage: hint.open ? hintCopy() : '', hintTrigger: triggerDescription(),
              onHintDismiss: () => hideHint(true), onHintSettings: openHintSettings, onHintShown: hintShown,
            }) });
            app.use(i18n).mount(container);
            return app;
          },
          onRemove: app => app?.unmount(),
        });
        if (ctx.isInvalid) return;
        ui = created;
        ui.shadowHost.setAttribute('data-wuji-input-translation', '');
        ui.mount();
      })().catch(error => { uiTask = undefined; throw error; });
      await uiTask;
      if (ctx.isInvalid || !ui || !stillValid()) return;
      const root = feedbackRoot(field);
      if (ui.shadowHost.parentElement !== root) root.appendChild(ui.shadowHost);
    }
    function feedback(current: Session, message: string, canUndo = false) {
      if (session !== current) return;
      state.pending = false;
      state.message = message;
      state.canUndo = canUndo;
      state.id++;
      state.open = true;
      clearTimeout(feedbackTimer);
      feedbackTimer = setTimeout(cancel, 3000);
    }
    async function write(field: Field, value: string, current: Session): Promise<boolean> {
      if (!valid(current) || (field.maxLength >= 0 && value.length > field.maxLength)) return false;
      const prototype = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set;
      if (!setter) return false;
      writing = true;
      try {
        setter.call(field, value);
        field.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType: 'insertReplacementText', data: value }));
      } finally { writing = false; }
      // 网页渲染
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
      return session === current && supported(field) && hasFocus(current) && location.href === current.url && field.value === value;
    }
    async function undo() {
      const current = session;
      if (!current?.translation || !state.canUndo || !valid(current)) { cancel(); return; }
      state.open = false;
      clearInterval(monitor);
      clearTimeout(feedbackTimer);
      try {
        if (await write(current.target, current.original, current) && session === current) {
          current.target.focus({ preventScroll: true });
          current.target.setSelectionRange(current.original.length, current.original.length);
        }
      } catch { /* 网站拒绝回填 */ }
      if (session === current) cancel();
    }
    async function finish(current: Session, event: InputTranslationEvent) {
      if (!valid(current)) { if (session === current) cancel(); return; }
      clearTimeout(requestTimer);
      clearInterval(monitor);
      const previous = connection;
      connection = undefined;
      previous?.disconnect();
      if (!event.ok && event.error === 'cancelled') { cancel(); return; }
      let translation = event.ok ? event.translation : undefined;
      if (translation && current.target instanceof HTMLInputElement) translation = translation.replace(/[\r\n]+/gu, ' ');
      if (translation && current.target.maxLength >= 0 && translation.length > current.target.maxLength) translation = undefined;
      const value = translation || current.original;
      const fits = current.target.maxLength < 0 || value.length <= current.target.maxLength;
      try {
        if (!fits || !(await write(current.target, value, current))) {
          if (session !== current) return;
          if (!supported(current.target) || !hasFocus(current)) { cancel(); return; }
          // 后续改动
          if (current.target.value !== current.snapshot && current.target.value !== current.original) { cancel(); return; }
          current.snapshot = current.target.value;
          current.translation = undefined;
          feedback(current, i18n.global.t('inputTranslationFailed'));
        } else {
          current.snapshot = value;
          current.translation = translation;
          state.pending = false;
          if (translation) current.target.setSelectionRange(value.length, value.length);
          feedback(current, i18n.global.t(translation ? 'inputTranslationReplaced' : !event.ok && event.error === 'too-long' ? 'inputTranslationTooLong' : 'inputTranslationFailed', { language: i18n.global.t(`translationLanguage_${settings!.target.replaceAll('-', '_')}`) }), !!translation);
        }
      } catch {
        if (session === current) feedback(current, i18n.global.t('inputTranslationFailed'));
      }
      if (session === current) startMonitor();
    }
    async function translate(field: Field, inserted: number, caret: number) {
      if (!settings || !enabled || !supported(field) || focusedField() !== field) return;
      cancel();
      const snapshot = field.value;
      const original = inserted && snapshot.slice(caret - inserted, caret) === ' '.repeat(inserted)
        ? snapshot.slice(0, caret - inserted) + snapshot.slice(caret) : snapshot;
      if (!original.trim()) return;
      const current: Session = { target: field, snapshot, original, url: location.href };
      session = current;
      state.target = field;
      state.pending = original.length <= inputTranslationLimit;
      startMonitor();
      try { await ensureUi(field, () => valid(current)); }
      catch { cancel(); console.warn('Input translation UI initialization failed'); return; }
      if (ctx.isInvalid || !valid(current)) { if (session === current) cancel(); return; }
      if (original.length > inputTranslationLimit) { feedback(current, i18n.global.t('inputTranslationTooLong')); return; }
      try {
        const port = browser.runtime.connect({ name: inputTranslationWebPort });
        connection = port;
        port.onMessage.addListener((event: InputTranslationEvent) => { if (connection === port) void finish(current, event); });
        port.onDisconnect.addListener(() => { if (connection === port) void finish(current, { ok: false }); });
        requestTimer = setTimeout(() => { void finish(current, { ok: false }); }, 65_000);
        port.postMessage({ text: original, source: settings.source, target: settings.target });
      } catch { void finish(current, { ok: false }); }
    }
    function onKeydown(event: KeyboardEvent) {
      if (ownEvent(event) || !event.isTrusted) return;
      if (event.key === 'Escape') { cancel(); resetCounter(); return; }
      if (composing || event.isComposing || event.keyCode === 229) { resetCounter(); return; }
      hideHint();
      const field = eventField(event);
      if (!enabled || !settings || !field || !supported(field) || event.repeat
        || field.selectionStart !== field.selectionEnd) { resetCounter(); return; }
      if (state.pending) { resetCounter(); return; }
      const trigger = settings.trigger;
      if (trigger.type === 'combination') {
        resetCounter();
        if (event.code === trigger.code && event.ctrlKey === trigger.ctrl && event.altKey === trigger.alt
          && event.shiftKey === trigger.shift && event.metaKey === trigger.meta) {
          event.preventDefault();
          void translate(field, 0, field.selectionStart ?? 0);
        }
        return;
      }
      if (event.key !== ' ' || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) { resetCounter(); return; }
      const caret = field.selectionStart ?? 0;
      const time = Date.now();
      if (!counter || counter.target !== field || time - counter.time >= 600 || counter.caret !== caret) counter = { target: field, count: 0, time, caret, inserted: 0 };
      counter.count++;
      counter.time = time;
      if (counter.count !== 3) return;
      const inserted = counter.inserted;
      resetCounter();
      event.preventDefault();
      void translate(field, inserted, caret);
    }
    function onInput(event: Event) {
      if (writing || ownEvent(event)) return;
      const field = eventField(event);
      if (session?.target === field) cancel();
      if (event.isTrusted) {
        hideHint();
        if (field && !composing) scheduleHint(field);
      }
      if (field && counter?.target === field && event instanceof InputEvent && event.isTrusted
        && event.inputType === 'insertText' && event.data === ' ' && !event.isComposing) {
        counter.caret = field.selectionStart ?? 0;
        counter.inserted++;
      } else resetCounter();
    }
    async function refreshSettings() {
      const revision = ++settingsRevision;
      enabled = false;
      modelReady = false;
      cancel();
      resetCounter();
      try {
        const result = await browser.runtime.sendMessage({ type: inputTranslationSettingsMessage });
        if (ctx.isInvalid || revision !== settingsRevision || !result?.settings || !result.messages) return;
        initializeContentI18n(result.interfaceLanguage, result.messages);
        settings = result.settings;
        enabled = result.enabled === true;
        modelReady = result.modelReady === true;
        hintSeen ||= result.hintSeen === true;
      } catch { /* 配置不可用时停用 */ }
    }
    ctx.addEventListener(document, 'close', event => {
      if (event.target instanceof HTMLDialogElement && ui && event.target.contains(ui.shadowHost)) {
        cancel();
        resetCounter();
      }
    }, true);
    ctx.addEventListener(document, 'focusin', event => {
      if (ownEvent(event)) return;
      const field = eventField(event);
      if (field) observeHintField(field);
    }, true);
    ctx.addEventListener(document, 'beforeinput', event => {
      if (ownEvent(event) || !event.isTrusted) return;
      const field = eventField(event);
      if (field) observeHintField(field);
    }, true);
    ctx.addEventListener(document, 'keydown', onKeydown, { capture: true });
    ctx.addEventListener(document, 'input', onInput, true);
    ctx.addEventListener(document, 'change', onInput, true);
    ctx.addEventListener(document, 'compositionstart', event => {
      if (ownEvent(event)) return;
      composing = true;
      hideHint();
      resetCounter();
      if (session?.target === eventField(event)) cancel();
    }, true);
    ctx.addEventListener(document, 'compositionend', event => {
      if (ownEvent(event)) return;
      composing = false;
      const field = eventField(event);
      if (event.isTrusted && field) scheduleHint(field, true);
    }, true);
    ctx.addEventListener(document, 'pointerdown', event => { if (!ownEvent(event)) { hideHint(); resetCounter(); } }, true);
    ctx.addEventListener(document, 'selectionchange', () => { if (counter && (focusedField() !== counter.target || counter.target.selectionStart !== counter.caret || counter.target.selectionEnd !== counter.caret)) resetCounter(); });
    ctx.addEventListener(document, 'focusin', event => {
      if (ownEvent(event)) return;
      composing = false;
      hideHint();
      resetCounter();
      if (session && eventField(event) !== session.target) cancel();
      void browser.runtime.sendMessage({ type: inputTranslationFocus }).catch(() => undefined);
    }, true);
    ctx.addEventListener(document, 'focusout', event => {
      if (ownEvent(event)) return;
      resetCounter();
      queueMicrotask(() => {
        if (session && !hasFocus(session)) cancel();
        if (hint.target && !hintEligible(hint.target)) hideHint();
        else if (!hint.open) hideHint();
      });
    }, true);
    ctx.addEventListener(window, 'blur', () => { resetCounter(); cancel(); });
    ctx.addEventListener(window, 'pagehide', () => { resetCounter(); cancel(); });
    ctx.addEventListener(window, 'pageshow', () => { void refreshSettings(); });
    ctx.addEventListener(window, 'popstate', () => { resetCounter(); cancel(); });
    ctx.addEventListener(window, 'hashchange', () => { resetCounter(); cancel(); });
    ctx.addEventListener(document, 'visibilitychange', () => { if (document.hidden) { resetCounter(); cancel(); } });
    const onMessage: Parameters<typeof browser.runtime.onMessage.addListener>[0] = (message, sender) => {
      if (sender.id === browser.runtime.id && message?.type === inputTranslationRefresh) void refreshSettings();
      if (sender.id === browser.runtime.id && message?.type === 'input-translation:hint-seen') {
        hintSeen = true;
        if (!hint.open) hideHint();
      }
      return undefined;
    };
    browser.runtime.onMessage.addListener(onMessage);
    ctx.onInvalidated(() => {
      enabled = false;
      settingsRevision++;
      resetCounter();
      cancel();
      browser.runtime.onMessage.removeListener(onMessage);
      hideHint(true);
      ui?.remove();
    });
    await refreshSettings();
    const initialField = focusedField();
    if (initialField instanceof HTMLInputElement || initialField instanceof HTMLTextAreaElement) observeHintField(initialField);
  },
});
