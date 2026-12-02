import { registerSubtitleBackground } from '@/features/subtitles/background';
import { getDomain } from 'tldts';
import { inputTranslationPort, inputTranslationWebPort, inputTranslationSettingsMessage, inputTranslationRefresh, inputTranslationFocus, inputTranslationLimit, isInputTranslationRequest, type InputTranslationEvent } from '@/shared/input-translation';
import { getInputTranslationSettings } from '@/services/input-translation-settings';
import { translateInput } from '@/services/translation/input-engine';
import { createAutoUpdateGuard, type AutoUpdateState } from '@/features/page-translation/auto-update-guard';
import { browser } from 'wxt/browser';
import { loadEnabledGlossaryEntries, runGlossaryRequest } from '@/services/glossary';
import { GlossaryMatcher } from '@/services/glossary-matcher';
import {
  GLOSSARY_DIRECTORY_KEY,
  MATCHED_TERMINOLOGY_LIMIT,
  isGlossaryRequest,
  type MatchedTerminology,
} from '@/shared/glossary';
import providersRegistry from '@/data/providers.json';
import { loadLocaleResources } from '@/i18n/resources';
import { isTranslationLanguage, translationLanguageKey, type TranslationLanguageCode } from '@/shared/languages';
import type { DisplayMode } from '@/shared/settings.types';
import { isSupportedPageUrl } from '@/shared/page-support';
import {
  getChangedSiteDisabledHosts, getCustomModelConfig, getDisplayMode, getModelApiKey, getSelectedModelProvider,
  getSiteAutoTranslate, getSiteParagraphTranslation, getSiteRules, getTranslationLanguageSettings, hasSiteDisabledChange, isModelProviderId,
  isSiteDisabled, saveTranslationLanguage, watchDisplayMode,
} from '@/services/settings';
import { buildChatUrl, isCustomModelConfigured, ModelRequestError, requestModel, resolveModel, type ModelRequestConfig, type ModelRequestErrorCode } from '@/services/translation/model-client';
import { createPageTranslationCache, type PageTranslationCache } from '@/services/translation/page-translation-cache';
import { debugPageScopePreview, translatePageBatch } from '@/services/translation/page-batch-engine';
import {
  isPagePillPosition, pagePillPositionMessage, isPageBatchRequest, isParagraphPageContext, pageBatchPort, paragraphBatchPort, paragraphFullPageState, pageBatchNavigationLimit, pageBatchPrefetchLimit, pageDisplayModeChanged,
  pageOverviewResumed, pageRouteKey, pageScopePreviewCommand, pageSessionCommand, pageSessionControl, pageSessionPort,
  type PageSessionCommand, type PageSessionEvent, type PageSessionStatus,
} from '@/shared/page-batch';
import { getTranslationCacheSummary, clearTranslationCache, type CacheClearTarget, type CacheManagementResult } from '@/services/translation/translation-cache-store';
import { hashCacheValue, fingerprintGlossary } from '@/services/translation/cache-fingerprint';
import { pageBatchSystemPrompt, pageBatchContextInstruction } from '@/shared/page-batch-prompt';
import { selectionSystemPrompt, selectionErrorCode, translateSelection } from '@/services/translation/selection-engine';
import {
  isSelectionTranslationRequest,
  type SelectionTranslationEvent,
} from '@/shared/selection-translation';

function pagePillPositionKey(hostname: string): string {
  const site = getDomain(hostname, { allowPrivateDomains: true }) ?? hostname;
  return `pageTranslation:position:${site}`;
}

interface ModelTestMessage {
  type: 'model:test';
  requestId: string;
  providerId: string;
}

interface ModelCancelMessage {
  type: 'model:cancel-test';
  requestId: string;
}

function isModelMessage(value: unknown): value is ModelTestMessage | ModelCancelMessage {
  if (!value || typeof value !== 'object' || !('type' in value) || !('requestId' in value)) return false;
  return (value.type === 'model:test' || value.type === 'model:cancel-test') && typeof value.requestId === 'string';
}

export default defineBackground(() => {
  registerSubtitleBackground({
    disabled: isSelectionSiteDisabled,
    settings: async () => ({ languages: await getTranslationLanguageSettings(browser.i18n.getUILanguage()), displayMode: await getDisplayMode(), messages: await getMenuMessages() }),
    snapshot: getGlossaryMatcher,
    match: (texts,target,host,snapshot) => matchTerminology(texts,target as TranslationLanguageCode,host,snapshot),
  });
  const inputHintKey = 'inputTranslation:first-hint-done';
  let inputHintTask: Promise<unknown> = Promise.resolve();
  let inputHintLease: { tabId: number; frameId: number; url: string; token: string; expires: number } | undefined;
  function markInputHintDone() {
    const task = inputHintTask.then(async () => {
      await browser.storage.local.set({ [inputHintKey]: true });
      inputHintLease = undefined;
    }).catch(() => console.warn('Input hint record failed'));
    inputHintTask = task;
    return task;
  }
  const inputJobs = new Map<number, { frameId: number; cancel: () => void }>();
  function inputSender(sender: { id?: string; url?: string; frameId?: number; tab?: { id?: number; url?: string } }) {
    if (sender.id !== browser.runtime.id || sender.tab?.id === undefined || !Number.isInteger(sender.frameId)
      || sender.frameId! < 0 || !sender.url || !URL.canParse(sender.url)
      || !isSupportedPageUrl(new URL(sender.url)) || !sender.tab.url || !URL.canParse(sender.tab.url)
      || !isSupportedPageUrl(new URL(sender.tab.url))) return;
    return { tabId: sender.tab.id, frameId: sender.frameId!, url: sender.url, tabUrl: sender.tab.url };
  }
  browser.runtime.onConnect.addListener(port => {
    if (port.name !== inputTranslationPort && port.name !== inputTranslationWebPort) return;
    const web = port.name === inputTranslationWebPort ? inputSender(port.sender ?? {}) : undefined;
    const preview = port.name === inputTranslationPort && port.sender?.id === browser.runtime.id
      && port.sender.url?.split(/[?#]/)[0] === browser.runtime.getURL('/options.html');
    if (!web && !preview) { port.disconnect(); return; }
    const controller = new AbortController();
    let disconnected = false;
    let cancelled = false;
    let started = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    function post(event: InputTranslationEvent) {
      if (disconnected) return;
      try { port.postMessage(event); } catch { disconnected = true; controller.abort(); }
    }
    const job = { frameId: web?.frameId ?? 0, cancel() {
      cancelled = true;
      controller.abort();
      clearTimeout(timer);
      post({ ok: false, error: 'cancelled' });
      if (web && inputJobs.get(web.tabId) === job) inputJobs.delete(web.tabId);
    } };
    port.onDisconnect.addListener(() => {
      disconnected = true;
      clearTimeout(timer);
      controller.abort();
      if (web && inputJobs.get(web.tabId) === job) inputJobs.delete(web.tabId);
    });
    port.onMessage.addListener((request: unknown) => {
      if (started) return;
      started = true;
      if (!isInputTranslationRequest(request)) {
        const tooLong = request && typeof request === 'object' && 'text' in request
          && typeof request.text === 'string' && request.text.length > inputTranslationLimit;
        post({ ok: false, ...(tooLong ? { error: 'too-long' as const } : {}) });
        return;
      }
      if (web) { inputJobs.get(web.tabId)?.cancel(); inputJobs.set(web.tabId, job); }
      timer = setTimeout(() => controller.abort(), 60_000);
      void (async () => {
        let actual = request;
        if (web) {
          const [settings, disabled] = await Promise.all([getInputTranslationSettings(), isSelectionSiteDisabled(web.url, web.tabUrl)]);
          if (!settings.enabled || disabled) { job.cancel(); return; }
          actual = { text: request.text, source: settings.source, target: settings.target };
        }
        controller.signal.throwIfAborted();
        const translation = await translateInput(actual, controller.signal);
        controller.signal.throwIfAborted();
        post({ ok: true, translation });
        if (!disconnected) await markInputHintDone();
      })().catch(() => { if (!cancelled) post({ ok: false }); }).finally(() => {
        clearTimeout(timer);
        if (web && inputJobs.get(web.tabId) === job) inputJobs.delete(web.tabId);
      });
    });
  });
  browser.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes[inputHintKey]?.newValue === true) {
      void browser.tabs.query({ url: ['http://*/*', 'https://*/*'] }).then(tabs => Promise.all(tabs.map(tab =>
        tab.id === undefined ? undefined : browser.tabs.sendMessage(tab.id, { type: 'input-translation:hint-seen' }).catch(() => undefined),
      ))).catch(() => undefined);
    }
    if (area !== 'local' || !Object.keys(changes).some(key => key !== inputHintKey && (key.startsWith('inputTranslation:')
      || key.startsWith('model:') || /^siteRules:.+:disabled$/u.test(key) || key === 'interfaceLanguage'))) return;
    for (const job of inputJobs.values()) job.cancel();
    void browser.tabs.query({ url: ['http://*/*', 'https://*/*'] }).then(tabs => Promise.all(tabs.map(tab =>
      tab.id === undefined ? undefined : browser.tabs.sendMessage(tab.id, { type: inputTranslationRefresh }).catch(() => undefined),
    ))).catch(() => console.warn('Input translation settings refresh failed'));
  });
  browser.tabs.onRemoved.addListener(tabId => inputJobs.get(tabId)?.cancel());
  browser.tabs.onUpdated.addListener((tabId, change) => {
    if (change.status === 'loading' || change.url) inputJobs.get(tabId)?.cancel();
  });
  const selectionMenuId = 'translate-selection';
  const pageMenuId = 'translate-page';
  const previewEnabled = import.meta.env.DEV && debugPageScopePreview;
  let menuTask: Promise<void> = Promise.resolve();
  const selectionTasks = new Map<string, Promise<void>>();
  const selectionLoads = new Map<string, Promise<void>>();
  let glossaryRevision = 0;
  type GlossarySnapshot = { matcher: GlossaryMatcher; fingerprint: string };
  let glossaryCache: { revision: number; task: Promise<GlossarySnapshot> } | undefined;

  function invalidateGlossaryMatcher() {
    glossaryRevision++;
    glossaryCache = undefined;
  }

  async function getGlossaryMatcher(): Promise<GlossarySnapshot> {
    const revision = glossaryRevision;
    if (!glossaryCache || glossaryCache.revision !== revision) {
      glossaryCache = {
        revision,
        task: loadEnabledGlossaryEntries(getMenuMessages).then(async entries => ({
          matcher: new GlossaryMatcher(entries), fingerprint: await fingerprintGlossary(entries),
        })),
      };
    }

    const current = glossaryCache;
    try {
      const snapshot = await current.task;
      return revision === glossaryRevision ? snapshot : getGlossaryMatcher();
    } catch (error) {
      if (glossaryCache === current) glossaryCache = undefined;
      throw error;
    }
  }

  async function matchTerminology(
    texts: string[],
    targetLanguage: TranslationLanguageCode,
    hostname: string,
    snapshot: GlossarySnapshot | undefined,
  ): Promise<MatchedTerminology[]> {
    try {
      if (!snapshot) return [];
      const { matcher } = snapshot;
      const uniqueTexts = [...new Set(texts.filter(Boolean))];
      const terminology = new Map<string, MatchedTerminology>();

      for (const text of uniqueTexts) {
        for (const match of matcher.match(text, targetLanguage, hostname)) {
          if (!terminology.has(match.source)) {
            terminology.set(match.source, {
              source: match.source,
              translations: match.translations,
            });
          }
        }
      }

      return [...terminology.values()].slice(0, MATCHED_TERMINOLOGY_LIMIT);
    } catch {
      console.warn('Glossary matching failed');
      return [];
    }
  }

  function ensureSelectionLoaded(tabId: number, frameId = 0) {
    const key = `${tabId}:${frameId}`;
    const existing = selectionLoads.get(key);
    if (existing) return existing;
    const task = (async () => {
      try {
        if ((await browser.tabs.sendMessage(tabId, { type: 'selection:ping' }, { frameId }))?.ok === true) return;
      } catch {
        // 首次按需加载
      }
      await browser.scripting.executeScript({
        target: { tabId, frameIds: [frameId] },
        files: ['/content-scripts/selection.js'],
      });
    })();
    selectionLoads.set(key, task);
    void task.finally(() => {
      if (selectionLoads.get(key) === task) selectionLoads.delete(key);
    }).catch(() => undefined);
    return task;
  }

  // 清理旧版动态注册
  void browser.scripting.getRegisteredContentScripts().then(async scripts => {
    const ids = scripts.filter(script => script.id.startsWith('wuji-selection:')).map(script => script.id);
    if (ids.length) await browser.scripting.unregisterContentScripts({ ids });
  }).catch(error => console.warn('Legacy selection script cleanup failed', error));

  async function refreshSelectionSettings() {
    const tabs = await browser.tabs.query({});
    await Promise.all(tabs.map(async tab => {
      if (tab.id === undefined) return;
      try {
        await browser.tabs.sendMessage(tab.id, { type: 'selection:refresh' });
      } catch {
        // 未加载脚本的页面跳过
      }
    }));
  }

  function paragraphSettingsChanged(changes: Record<string, unknown>) {
    return Object.keys(changes).some(key => key === 'translation:target'
      || key === 'model:selectedProvider' || key === 'model:custom' || key.startsWith('model:apiKey:')
      || key === GLOSSARY_DIRECTORY_KEY || key.startsWith('glossary_terms_'));
  }

  browser.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (paragraphSettingsChanged(changes)) {
      void browser.tabs.query({}).then(tabs => Promise.all(tabs.flatMap(({ id }) => id === undefined ? [] : [
        browser.tabs.sendMessage(id, { type: 'paragraph:invalidate' }, { frameId: 0 }).catch(() => undefined),
      ]))).catch(() => undefined);
    }
    if (GLOSSARY_DIRECTORY_KEY in changes
      || 'interfaceLanguage' in changes
      || Object.keys(changes).some(key => key.startsWith('glossary_terms_'))) {
      invalidateGlossaryMatcher();
    }
    const paragraphHosts = new Set(Object.keys(changes).flatMap(key => {
      const match = /^siteRules:(.+):paragraph$/u.exec(key);
      return match?.[1] ? [match[1]] : [];
    }));
    if (paragraphHosts.size) {
      void browser.tabs.query({}).then(tabs => Promise.all(tabs.flatMap(({ id, url }) =>
        id !== undefined && url && URL.canParse(url) && paragraphHosts.has(new URL(url).hostname)
          ? [browser.tabs.sendMessage(id, { type: 'paragraph:refresh' }, { frameId: 0 }).catch(() => undefined)] : [],
      ))).catch(() => undefined);
    }
    if (Object.keys(changes).some(key => /^siteRules:.+:selection$/u.test(key))
      || getChangedSiteDisabledHosts(changes).length > 0
      || 'interfaceLanguage' in changes || 'translation:target' in changes) {
      void refreshSelectionSettings().catch(error => console.warn('Selection settings refresh failed', error));
    }
  });

  async function isSelectionSiteDisabled(frameUrl: string, tabUrl?: string): Promise<boolean> {
    const topUrl = tabUrl && URL.canParse(tabUrl) ? new URL(tabUrl) : undefined;
    const [frameDisabled, tabDisabled] = await Promise.all([
      isSiteDisabled(frameUrl),
      topUrl && isSupportedPageUrl(topUrl) && topUrl.hostname !== new URL(frameUrl).hostname
        ? isSiteDisabled(topUrl.href)
        : false,
    ]);
    return frameDisabled || tabDisabled;
  }

  async function getSelectionSettings(hostname: string, includeMessages: boolean) {
    const [settings, stored, providerId, rules, messages] = await Promise.all([
      getTranslationLanguageSettings(browser.i18n.getUILanguage()),
      browser.storage.local.get('interfaceLanguage'),
      getSelectedModelProvider(),
      getSiteRules(hostname),
      includeMessages ? loadLocaleResources() : undefined,
    ]);
    const name = providerId === 'custom'
      ? (await getCustomModelConfig()).model.trim()
      : providersRegistry.providers[providerId].name;
    return { ok: true as const, settings, interfaceLanguage: stored.interfaceLanguage, engine: { providerId, name }, selectionEnabled: rules.selection, ...(messages ? { messages } : {}) };
  }

  async function getMenuMessages() {
    const stored = await browser.storage.local.get('interfaceLanguage');
    const preference = stored.interfaceLanguage;
    const locale = preference === 'en' || preference === 'zh-CN'
      ? preference : browser.i18n.getUILanguage();
    const messages = await loadLocaleResources();
    return /^zh(?:[-_]|$)/i.test(locale) ? messages['zh-CN'] : messages.en;
  }

  function refreshContextMenus() {
    // 串行更新，避免旧文案覆盖
    menuTask = menuTask.then(async () => {
      const [messages, settings, platform, commands] = await Promise.all([
        getMenuMessages(),
        getTranslationLanguageSettings(browser.i18n.getUILanguage()),
        browser.runtime.getPlatformInfo(),
        browser.commands.getAll(),
      ]);
      const shortcut = commands.find(command => command.name === pageMenuId)?.shortcut;
      const shortcutLabel = platform.os === 'mac' ? shortcut?.replace(/(?:Alt|Option)\+/g, '⌥+') : shortcut;
      const target = (messages as Record<string, { message: string }>)[translationLanguageKey(settings.target)]?.message ?? settings.target;
      const pageTitle = messages.contextMenuTranslatePage.message.replace('{target}', target)
        + (shortcutLabel ? ` (${shortcutLabel})` : '');
      await browser.contextMenus.removeAll();
      const documentUrlPatterns = ['http://*/*', 'https://*/*'];
      const createMenu = (id: string, title: string, contexts: ['selection'] | ['page']) => new Promise<void>((resolve, reject) => {
        browser.contextMenus.create({ id, title, contexts, documentUrlPatterns }, () => {
          const error = browser.runtime.lastError;
          if (error) reject(new Error(error.message));
          else resolve();
        });
      });
      await createMenu(selectionMenuId, messages.contextMenuTranslateSelection.message, ['selection']);
      await createMenu(pageMenuId, pageTitle, ['page']);
    }).catch(() => console.warn('Context menu setup failed'));
  }

  const pageScriptLoads = new Map<number, Promise<unknown>>();
  const idlePageSession: PageSessionStatus = { state: 'idle', applied: 0, skipped: 0 };

  function loadPageScript(tabId: number) {
    let loading = pageScriptLoads.get(tabId);
    if (!loading) {
      loading = browser.scripting.executeScript({
        target: { tabId, frameIds: [0] },
        files: ['/content-scripts/page-translation.js'],
      }).finally(() => pageScriptLoads.delete(tabId));
      pageScriptLoads.set(tabId, loading);
    }
    return loading;
  }

  let displayModeChange: { mode: DisplayMode } | undefined;

  watchDisplayMode(mode => {
    const change = { mode };
    displayModeChange = change;
    void browser.tabs.query({}).then(tabs => {
      if (displayModeChange !== change) return;
      for (const tab of tabs) {
        if (tab.id === undefined || !tab.url || !isSupportedPageUrl(new URL(tab.url))) continue;
        void browser.tabs.sendMessage(tab.id, { type: pageDisplayModeChanged, displayMode: mode }, { frameId: 0 })
          .catch(() => undefined);
      }
    }).catch(error => console.warn('Display mode refresh failed', error));
  });

  async function controlPageSession(
    tabId: number, command: PageSessionCommand | 'startOverview' | 'stopOverview', expectedUrl: string,
  ) {
    const tab = await browser.tabs.get(tabId);
    const url = tab.url;
    const starting = command === 'start' || command === 'startOverview';
    if (!url || !isSupportedPageUrl(new URL(url)) || pageRouteKey(url) !== pageRouteKey(expectedUrl)
      || (starting && (!tab.active || tab.status === 'loading'))) return idlePageSession;

    const send = (action: typeof command, mode?: DisplayMode) =>
      browser.tabs.sendMessage(tabId, { type: pageSessionCommand, command: action, url, displayMode: mode }, { frameId: 0 });
    const notifyParagraph = (paused: boolean) => browser.tabs.sendMessage(tabId, {
      type: paragraphFullPageState, paused, url,
    }, { frameId: 0 }).catch(() => undefined);
    if (starting) {
      if (await isSiteDisabled(url)) return idlePageSession;
      if (command === 'startOverview' && !await getSiteAutoTranslate(new URL(url).hostname)) return idlePageSession;
      if (!await send('status').catch(() => undefined)) await loadPageScript(tabId);
      const previousChange = displayModeChange;
      const storedMode = await getDisplayMode();
      const mode = displayModeChange !== previousChange ? displayModeChange?.mode ?? storedMode : storedMode;
      if (command === 'startOverview') {
        const current = await browser.tabs.get(tabId);
        if (!current.active || current.status === 'loading' || current.url !== url
          || !await getSiteAutoTranslate(new URL(url).hostname)) return idlePageSession;
      }
      if (await isSiteDisabled(url)) return idlePageSession;
      if (command !== 'start') return (await send(command, mode)) ?? idlePageSession;
      await notifyParagraph(true);
      try {
        const status = (await send(command, mode)) ?? idlePageSession;
        if (status.state === 'idle') await notifyParagraph(false);
        return status;
      } catch (error) {
        await notifyParagraph(false);
        throw error;
      }
    }
    if (command === 'stop') {
      const status = (await send(command)) ?? idlePageSession;
      if (status.state === 'idle') await notifyParagraph(false);
      return status;
    }
    if (command === 'stopOverview' && await getSiteAutoTranslate(new URL(url).hostname)) return idlePageSession;
    return (await send(command).catch(() => undefined)) ?? idlePageSession;
  }

  function startOverview(tabId: number, url: string | undefined) {
    if (url) void controlPageSession(tabId, 'startOverview', url).catch(() => undefined);
  }

  browser.tabs.onUpdated.addListener((tabId, change, tab) => {
    if (change.url) void browser.tabs.sendMessage(tabId, {
      type: pageSessionCommand, command: 'routeChanged', url: change.url,
    }, { frameId: 0 }).catch(() => undefined);
    if (tab.active && (change.status === 'complete' || (change.url && tab.status === 'complete'))) {
      startOverview(tabId, tab.url);
    }
  });

  browser.tabs.onActivated.addListener(({ tabId }) => {
    void browser.tabs.get(tabId).then(tab => startOverview(tabId, tab.url)).catch(() => undefined);
  });

  let siteAvailabilityTask: Promise<void> = Promise.resolve();
  browser.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    const hosts = getChangedSiteDisabledHosts(changes);
    if (!hosts.length) return;

    siteAvailabilityTask = siteAvailabilityTask.then(async () => {
      const tabs = await browser.tabs.query({});
      await Promise.all(tabs.map(async ({ id, url, active }) => {
        if (id === undefined || !url || !URL.canParse(url)
          || !isSupportedPageUrl(new URL(url)) || !hasSiteDisabledChange(url, hosts)) return;

        const disabled = await isSiteDisabled(url);
        await browser.tabs.sendMessage(id, { type: pageSessionCommand, command: 'siteAvailabilityChanged', url, disabled }, { frameId: 0 })
          .catch(() => undefined);
        if (!disabled && active) startOverview(id, url);
      }));
    }).catch(error => console.warn('Site availability refresh failed', error));
  });

  browser.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    const hosts = new Set(Object.keys(changes).flatMap(key => {
      const match = /^siteRules:(.+):autoTranslate$/u.exec(key);
      return match ? [match[1]!] : [];
    }));
    if (!hosts.size) return;

    void browser.tabs.query({}).then(tabs => Promise.allSettled(tabs.map(async ({ id, url, active }) => {
      if (id === undefined || !url || !URL.canParse(url)) return;
      const hostname = new URL(url).hostname;
      if (!hosts.has(hostname)) return;
      const enabled = await getSiteAutoTranslate(hostname);
      if (enabled && !active) return;
      await controlPageSession(id, enabled ? 'startOverview' : 'stopOverview', url);
    }))).catch(() => undefined);
  });

  // 打开全文翻译预览
  async function openPageScopePreview(tabId: number) {
    const messages = await getMenuMessages();
    const message = {
      type: 'page-translation:preview',
      copy: {
        debug: {
          belongs: messages.pageScopeDebugBelongs.message,
          batchLabel: messages.pageScopeDebugBatchLabel.message,
          idHint: messages.pageScopeDebugIdHint.message,
          sourceElement: messages.pageScopeDebugSourceElement.message,
          matchedElement: messages.pageScopeDebugMatchedElement.message,
          displayMode: messages.pageScopeDebugDisplayMode.message,
          layoutHint: messages.pageScopeDebugLayoutHint.message,
          modelTitle: messages.pageScopeDebugModelTitle.message,
          modelHint: messages.pageScopeDebugModelHint.message,
          structureTitle: messages.pageScopeDebugStructureTitle.message,
          linkReason: messages.pageScopeDebugLinkReason.message,
          buttonReason: messages.pageScopeDebugButtonReason.message,
          editableReason: messages.pageScopeDebugEditableReason.message,
          tableReason: messages.pageScopeDebugTableReason.message,
          disclosureReason: messages.pageScopeDebugDisclosureReason.message,

          guide: messages.pageScopeDebugGuide.message,
          exitInspect: messages.pageScopeDebugExitInspect.message,
          link: messages.pageScopeDebugLink.message,
          button: messages.pageScopeDebugButton.message,
          editable: messages.pageScopeDebugEditable.message,
          table: messages.pageScopeDebugTable.message,
          disclosure: messages.pageScopeDebugDisclosure.message,
          unavailable: messages.pageScopeDebugUnavailable.message,
          detection: messages.pageScopeDebugDetection.message,
          detail: messages.pageScopeDebugDetail.message,
          locate: messages.pageScopeDebugLocate.message,
          locateContainer: messages.pageScopeDebugLocateContainer.message,
          reason: messages.pageScopeDebugReason.message,
          element: messages.pageScopeDebugElement.message,
          impact: messages.pageScopeDebugImpact.message,
          stale: messages.pageScopeDebugStale.message,
          technical: messages.pageScopeDebugTechnical.message,
          depth: messages.pageScopeDebugDepth.message,
          nodes: messages.pageScopeDebugNodes.message,
          wrapper: messages.pageScopeDebugWrapper.message,
          break: messages.pageScopeDebugBreak.message,
          ancestor: messages.pageScopeDebugAncestor.message,
          fallback: messages.pageScopeDebugFallback.message,
          position: messages.pageScopeDebugPosition.message,
          parent: messages.pageScopeDebugParent.message,
        },
        title: messages.pageScopePreviewTitle.message,
        close: messages.pageScopePreviewClose.message,
        navigation: messages.pageScopePreviewNavigation.message,
        excluded: messages.pageScopePreviewExcluded.message,
        domMode: messages.pageScopePreviewDomMode.message,
        domDefault: messages.pageScopePreviewDomDefault.message,
        domTranslationOnly: messages.pageScopePreviewDomTranslationOnly.message,
        domNoText: messages.pageScopePreviewDomNoText.message,
        queued: messages.pageScopePreviewQueued.message,
        viewport: messages.pageScopePreviewViewport.message,
        prefetch: messages.pageScopePreviewPrefetch.message,
        batchPreview: messages.pageScopeBatchPreview.message,
        batchSegments: messages.pageScopeBatchSegments.message,
        batchTokens: messages.pageScopeBatchTokens.message,
        batchPending: messages.pageScopeBatchPending.message,
        batchTrial: {
          action: messages.pageScopeTrialAction.message,
          running: messages.pageScopeTrialRunning.message,
          moved: messages.pageScopeTrialMoved.message,
          summary: messages.pageScopeTrialSummary.message,
          missing: messages.pageScopeTrialMissing.message,
          usage: messages.pageScopeTrialUsage.message,
          usageUnavailable: messages.pageScopeTrialUsageUnavailable.message,
          original: messages.selectionSource.message,
          translation: messages.selectionTarget.message,
          errors: {
            config: messages.modelTestError_config.message,
            'https-required': messages.modelTestError_https_required.message,
            auth: messages.translationAuthFailed.message,
            permission: messages.pageScopeTrialPermission.message,
            balance: messages.pageScopeTrialBalance.message,
            'rate-limit': messages.pageScopeTrialRateLimit.message,
            model: messages.pageScopeTrialModel.message,
            network: messages.pageScopeTrialNetwork.message,
            timeout: messages.pageScopeTrialTimeout.message,
            'invalid-response': messages.pageScopeTrialInvalid.message,
            refused: messages.pageScopeTrialRefused.message,
            budget: messages.pageScopeSegmentOverBudget.message,
            unknown: messages.pageScopeTrialUnknown.message,
          },
        },
        rendering: {
          apply: messages.pageScopeRenderApply.message,
          restore: messages.pageScopeRenderRestore.message,
          applied: messages.pageScopeRenderApplied.message,
          pendingFragments: messages.pageScopeRenderPendingFragments.message,
          restored: messages.pageScopeRenderRestored.message,
          restorePreserved: messages.pageScopeRenderPreserved.message,
          skipped: {
            unchanged: messages.pageScopeRenderUnchanged.message,
            stale: messages.pageScopeRenderStale.message,
            layout: messages.pageScopeRenderLayout.message,
            inlineOrder: messages.pageScopeRenderInlineOrder.message,
          },
        },
        batchTriggers: {
          count: messages.pageScopeBatchCountLimit.message,
          budget: messages.pageScopeBatchBudgetLimit.message,
          timeout: messages.pageScopeBatchTimeout.message,
        },
        eligibility: {
          passed: messages.pageScopeEligibilityPassed.message,
          blocked: messages.pageScopeEligibilityBlocked.message,
          reasons: {
            stale: messages.pageScopeRenderStale.message,
            sourceCoverage: messages.pageScopeEligibilitySourceCoverage.message,
            partialSource: messages.pageScopeEligibilityPartialSource.message,
            complexContent: messages.pageScopeEligibilityComplexContent.message,
            unsupportedRoot: messages.pageScopeEligibilityUnsupportedRoot.message,
            unsafeAncestor: messages.pageScopeEligibilityUnsafeAncestor.message,
            rootLayout: messages.pageScopeEligibilityRootLayout.message,
            parentLayout: messages.pageScopeEligibilityParentLayout.message,
          },
        },
        segmentStatus: {
          queued: messages.pageScopeSegmentQueued.message,
          filtered: messages.pageScopeSegmentFiltered.message,
          pending: messages.pageScopeSegmentPending.message,
          scanning: messages.pageScopeSegmentScanning.message,
          ambiguous: messages.pageScopeSegmentAmbiguous.message,
          noSegment: messages.pageScopeSegmentMissing.message,
          ignored: messages.pageScopeSegmentIgnored.message,
        },
        segmentFilterReasons: {
          noTranslatableText: messages.pageScopeSegmentNoText.message,
          standaloneAddress: messages.pageScopeSegmentAddress.message,
          contentChanged: messages.pageScopeSegmentChanged.message,
          overBudget: messages.pageScopeSegmentOverBudget.message,
        },
        inspect: messages.pageScopePreviewInspect.message,
        inspectHint: messages.pageScopePreviewInspectHint.message,
        reasons: {
          excludedByRule: messages.pageScopePreviewExcludedByRule.message,
          notVisible: messages.pageScopePreviewNotVisible.message,
        },
      },
    };
    const sendPreview = () => browser.tabs.sendMessage(tabId, message, { frameId: 0 });
    const response = await sendPreview().catch(() => undefined);
    if (response?.ok === true) return;

    await loadPageScript(tabId);
    if ((await sendPreview())?.ok !== true) throw new Error('Page scope preview unavailable');
  }

  async function startPageTranslationFromAction(tabId?: number, url?: string) {
    if (tabId === undefined) return;
    const supported = url && URL.canParse(url) && isSupportedPageUrl(new URL(url));
    const status = supported
      ? await controlPageSession(tabId, 'start', url).catch(() => idlePageSession)
      : idlePageSession;
    if (status.state === 'idle' && supported && await isSiteDisabled(url)) return;

    const messages = await getMenuMessages();
    const started = status.state !== 'idle' && status.state !== 'failed';
    const title = started ? messages.extName
      : status.error === 'auth' ? messages.translationAuthFailed
      : supported ? messages.pageSessionUnavailable : messages.contextMenuUnsupportedPage;
    await browser.action.setTitle({ tabId, title: title.message });
    await browser.action.setBadgeText({ tabId, text: started ? '' : '!' });
  }

  const pageShortcutTasks = new Map<number, Promise<void>>();

  async function togglePageTranslationFromShortcut(tabId?: number, url?: string) {
    if (tabId === undefined || !url || !URL.canParse(url) || !isSupportedPageUrl(new URL(url))) return;
    // 同页按键串行
    const task = (pageShortcutTasks.get(tabId) ?? Promise.resolve()).catch(() => undefined).then(async () => {
      if (await isSiteDisabled(url)) return;
      const current = await controlPageSession(tabId, 'status', url);
      if (current.state === 'idle' || current.state === 'stopped') {
        await startPageTranslationFromAction(tabId, url);
      } else {
        await controlPageSession(tabId, 'stop', url);
        await browser.action.setTitle({ tabId, title: (await getMenuMessages()).extName.message });
        await browser.action.setBadgeText({ tabId, text: '' });
      }
    });
    pageShortcutTasks.set(tabId, task);
    try {
      await task;
    } finally {
      if (pageShortcutTasks.get(tabId) === task) pageShortcutTasks.delete(tabId);
    }
  }

  async function openSelection(tabId: number, frameId: number, text: string, url?: string, tabUrl?: string) {
    try {
      if (!url || !isSupportedPageUrl(new URL(url))) throw new Error('Unsupported page');
      if (await isSelectionSiteDisabled(url, tabUrl)) return;
      await ensureSelectionLoaded(tabId, frameId);
      const result = await browser.tabs.sendMessage(tabId, { type: 'selection:open', text }, { frameId });
      if (result?.ok !== true) throw new Error('Selection popup failed');
      await browser.action.setBadgeText({ tabId, text: '' });
      await browser.action.setTitle({ tabId, title: (await getMenuMessages()).extName.message });
    } catch {
      const messages = await getMenuMessages();
      await browser.action.setTitle({ tabId, title: messages.selectionOpenFailed.message });
      await browser.action.setBadgeText({ tabId, text: '!' });
    }
  }

  browser.contextMenus.onClicked.addListener((info, tab) => {
    if (info.menuItemId === selectionMenuId && tab?.id !== undefined && info.selectionText?.trim()) {
      const tabId = tab.id;
      const frameId = info.frameId ?? 0;
      const text = info.selectionText.trim();
      const key = `${tabId}:${frameId}`;
      // 同帧串行打开
      const task = (selectionTasks.get(key) ?? Promise.resolve())
        .catch(() => undefined)
        .then(() => openSelection(tabId, frameId, text, info.frameUrl ?? tab.url, tab.url));
      selectionTasks.set(key, task);
      void task.catch(() => console.warn('Selection popup failed')).finally(() => {
        if (selectionTasks.get(key) === task) selectionTasks.delete(key);
      });
    } else if (info.menuItemId === pageMenuId) {
      void startPageTranslationFromAction(tab?.id, tab?.url).catch(() => console.warn('Page translation action failed'));
    }
  });
  browser.commands.onCommand.addListener((command, tab) => {
    if (command !== pageMenuId && !(previewEnabled && command === pageScopePreviewCommand)) return;
    void (async () => {
      const activeTab = tab ?? (await browser.tabs.query({ active: true, currentWindow: true }))[0];
      if (command === pageMenuId) {
        await togglePageTranslationFromShortcut(activeTab?.id, activeTab?.url);
      } else if (activeTab?.id !== undefined && activeTab.url
        && isSupportedPageUrl(new URL(activeTab.url)) && !await isSiteDisabled(activeTab.url)) {
        await openPageScopePreview(activeTab.id);
      }
    })().catch(() => console.warn('Translation shortcut failed'));
  });
  browser.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && ('translation:target' in changes || 'interfaceLanguage' in changes)) {
      refreshContextMenus();
    }
  });
  refreshContextMenus();

  browser.runtime.onConnect.addListener(port => {
    if (port.name !== 'selection-translation') return;
    const sender = port.sender;
    if (sender?.id !== browser.runtime.id || sender.tab?.id === undefined || !sender.url) {
      port.disconnect();
      return;
    }
    const { url: frameUrl, tab } = sender;
    let hostname: string;
    try {
      const pageUrl = new URL(frameUrl);
      if (!isSupportedPageUrl(pageUrl)) {
        port.disconnect();
        return;
      }
      hostname = pageUrl.hostname;
    } catch {
      port.disconnect();
      return;
    }

    const controller = new AbortController();
    let started = false;
    port.onDisconnect.addListener(() => controller.abort());
    port.onMessage.addListener((request: unknown) => {
      if (started || !isSelectionTranslationRequest(request)) {
        port.postMessage({ type: 'failed', error: 'invalid-response' } satisfies SelectionTranslationEvent);
        return;
      }
      started = true;
      const texts = request.selection.mode === 'lookup'
        ? [request.selection.text, request.context.sentence]
        : [request.selection.text];
      void (async () => {
        const snapshot = await getGlossaryMatcher().catch(() => { console.warn('Glossary snapshot load failed'); return undefined; });
        const terminology = await matchTerminology(texts, request.targetLanguage, hostname, snapshot);
        if (controller.signal.aborted) return;
        const disabled = await isSelectionSiteDisabled(frameUrl, tab.url);
        if (controller.signal.aborted) return;
        if (disabled) {
          port.disconnect();
          return;
        }
        const result = await translateSelection(
          { ...request, terminology },
          preview => port.postMessage({ type: 'preview', result: preview } satisfies SelectionTranslationEvent),
          controller.signal,
          model => snapshot ? createPageTranslationCache({
            url: frameUrl, kind: 'selection', target: request.targetLanguage,
            model: [model.config, model.jsonOutput], prompt: selectionSystemPrompt, glossary: snapshot.fingerprint,
          }) : undefined,
        );
        if (!controller.signal.aborted) {
          port.postMessage({ type: 'completed', result } satisfies SelectionTranslationEvent);
        }
      })().catch(error => {
        if (!controller.signal.aborted) {
          port.postMessage({ type: 'failed', error: selectionErrorCode(error) } satisfies SelectionTranslationEvent);
        }
      });
    });
  });

  const pageBatchTasks = new Map<number, Promise<void>>();
  const autoUpdateKey = (tabId: number) => `pageAutoUpdate:${tabId}`;
  browser.tabs.onRemoved.addListener(tabId => {
    void browser.storage.session.remove(autoUpdateKey(tabId)).catch(() => undefined);
  });
  browser.runtime.onConnect.addListener(port => {
    const prefix = pageSessionPort + ':';
    const sessionId = port.name.startsWith(prefix) ? port.name.slice(prefix.length) : '';
    const session = /^[0-9a-f]{32}$/u.test(sessionId);
    const paragraph = port.name === paragraphBatchPort;
    if (!session && !paragraph && port.name !== pageBatchPort) return;
    const sender = port.sender;
    const tabId = sender?.tab?.id;
    const url = sender?.url;
    const pageUrl = url && URL.canParse(url) ? new URL(url) : undefined;
    if ((!paragraph && !session && !previewEnabled)
      || sender?.id !== browser.runtime.id || sender.frameId !== 0
      || tabId === undefined || !pageUrl || !isSupportedPageUrl(pageUrl)) {
      port.disconnect();
      return;
    }

    const guardKey = autoUpdateKey(tabId);
    const guard = session ? createAutoUpdateGuard(async () => {
      const entry = (await browser.storage.session.get(guardKey))[guardKey] as
        { sessionId: string; state: AutoUpdateState } | undefined;
      return entry?.sessionId === sessionId ? entry.state : undefined;
    }, state => browser.storage.session.set({ [guardKey]: { sessionId, state } })) : undefined;

    let currentRequest: AbortController | undefined;
    let used = false;
    let disconnected = false;
    let settings: { target: TranslationLanguageCode; model: Awaited<ReturnType<typeof resolveModel>> } | undefined;
    let translations: { profile: string; cache: PageTranslationCache } | undefined;

    async function getTranslationCache(target: string, model: Awaited<ReturnType<typeof resolveModel>>, snapshot: GlossarySnapshot | undefined) {
      if ((!session && !paragraph) || !snapshot) return;
      const profile = await hashCacheValue([target, model.config, model.jsonOutput, snapshot.fingerprint, glossaryRevision]);
      if (translations?.profile !== profile) {
        translations = { profile, cache: createPageTranslationCache({
          url: pageUrl!.href, kind: 'batch', target, model: [model.config, model.jsonOutput],
          prompt: pageBatchSystemPrompt + pageBatchContextInstruction, glossary: snapshot.fingerprint,
        }) };
      }
      return translations.cache;
    }

    port.onDisconnect.addListener(() => {
      disconnected = true;
      currentRequest?.abort();
      if (paragraph) browser.storage.onChanged.removeListener(invalidateParagraph);
    });

    function post(event: PageSessionEvent | { type: 'invalidated' }) {
      if (!disconnected) port.postMessage(event);
    }

    let invalidated = false;
    function invalidateParagraph(changes: Record<string, unknown>, area: string) {
      if (area !== 'local' || invalidated || !(paragraphSettingsChanged(changes)
        || `siteRules:${pageUrl!.hostname}:paragraph` in changes
        || hasSiteDisabledChange(pageUrl!.href, getChangedSiteDisabledHosts(changes)))) return;
      invalidated = true;
      currentRequest?.abort();
      post({ type: 'invalidated' });
    }
    if (paragraph) browser.storage.onChanged.addListener(invalidateParagraph);

    if (session) {
      const positionKey = pagePillPositionKey(pageUrl.hostname);
      const storedPosition = browser.storage.local.get(positionKey).catch(() => ({} as Record<string, unknown>));
      void Promise.all([getMenuMessages(), storedPosition, isSiteDisabled(pageUrl.href)]).then(async ([messages, stored, disabled]) => {
        if (disconnected) return;
        if (disabled) {
          port.disconnect();
          return;
        }
        const position = stored[positionKey];
        const icon = browser.runtime.getURL('/icon/32.png');
        post({ type: 'status-copy', position: isPagePillPosition(position) ? position : undefined, copy: {
          identifying: messages.pagePillIdentifying.message,
          translating: messages.pagePillTranslating.message,
          enabled: messages.pagePillEnabled.message,
          overviewTranslating: messages.pagePillOverviewTranslating.message,
          overviewComplete: messages.pagePillOverviewComplete.message,
          paused: messages.pageSessionFailed.message,
          auth: messages.translationAuthFailed.message,
          stop: messages.pagePillStop.message,
          stopped: messages.pagePillStopped.message,
          drag: messages.pagePillDrag.message,
          icon,
        } });
        const [languages, model] = await Promise.all([
          getTranslationLanguageSettings(browser.i18n.getUILanguage()), resolveModel(),
        ]);
        return { languages, model, messages, icon };
      })
        .then(async result => {
          if (!result) return;
          const { languages, model, messages, icon } = result;
          const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(
            JSON.stringify([languages.target, model.config]),
          ));
          if (disconnected) return;
          settings = { target: languages.target, model };
          const settingsKey = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
          post({ type: 'ready', settingsKey, autoUpdateCopy: {
            name: messages.extName.message,
            message: messages.pageAutoUpdatePaused.message,
            continueLabel: messages.pageAutoUpdateContinue.message,
            stopLabel: messages.pageAutoUpdateStop.message,
            icon,
          } });
        }).catch(error => post({
          type: 'failed', error: error instanceof ModelRequestError ? error.code : 'unknown',
        })).catch(() => undefined);
    }

    port.onMessage.addListener((request: unknown) => {
      if (guard && !disconnected && settings && request && typeof request === 'object'
        && 'type' in request && request.type === 'reading-progress' && 'at' in request && typeof request.at === 'number') {
        void guard.recordReadingProgress(request.at)
          .then(accepted => post({ type: 'reading-progress', accepted }))
          .catch(() => post({ type: 'reading-progress', accepted: false }));
        return;
      }
      if (guard && !disconnected && settings && (request === 'auto-update:continue' || request === 'auto-update:stop')) {
        const choice = request === 'auto-update:continue' ? 'continue' : 'stop';
        void (pageBatchTasks.get(tabId) ?? Promise.resolve()).catch(() => undefined)
          .then(() => !disconnected && guard.choose(choice))
          .then(accepted => post({ type: 'auto-update-choice', accepted, choice }))
          .catch(() => post({ type: 'auto-update-choice', accepted: false, choice }));
        return;
      }
      if (disconnected || invalidated || currentRequest || (!session && !paragraph && used) || (session && request === 'keepalive')) return;
      const zone = request && typeof request === 'object' && 'zone' in request ? request.zone : undefined;
      const pageContext = paragraph && request && typeof request === 'object' && 'pageContext' in request
        ? request.pageContext : undefined;
      const requestedTarget = request && typeof request === 'object' && 'target' in request ? request.target : undefined;
      const limit = Math.max(pageBatchNavigationLimit, pageBatchPrefetchLimit);
      if ((session && (!settings || (zone !== 'viewport' && zone !== 'prefetch'))) || !isPageBatchRequest(request, limit)
        || (pageContext !== undefined && !isParagraphPageContext(pageContext))
        || (paragraph && (!isTranslationLanguage(requestedTarget) || request.items.some(item => item.autoUpdate)))) {
        post({ type: 'failed', error: 'invalid-response' });
        return;
      }

      used = true;
      const controller = new AbortController();
      currentRequest = controller;
      const previous = pageBatchTasks.get(tabId);
      const task = (async () => {
        // 同一标签页串行请求
        await previous?.catch(() => undefined);
        if (controller.signal.aborted) return;
        const timeout = setTimeout(() => controller.abort(), 45_000);
        try {
          const target = settings?.target ?? (await getTranslationLanguageSettings(browser.i18n.getUILanguage())).target;
          if (paragraph && target !== requestedTarget) {
            invalidateParagraph({ 'translation:target': {} }, 'local');
            return;
          }
          const disabled = await isSiteDisabled(pageUrl.href) || paragraph && !await getSiteParagraphTranslation(pageUrl.hostname);
          if (controller.signal.aborted) return;
          if (disabled) {
            port.disconnect();
            return;
          }
          const model = settings?.model ?? await resolveModel();
          const snapshot = await getGlossaryMatcher().catch(() => { console.warn('Glossary snapshot load failed'); return undefined; });
          const cache = await getTranslationCache(target, model, snapshot);
          if (paragraph) controller.signal.throwIfAborted();
          const result = await translatePageBatch(request.items, target,
            texts => matchTerminology(texts, target, pageUrl.hostname, snapshot), controller.signal, model, cache, guard, pageContext);
          currentRequest = undefined;
          if (!invalidated) post({ type: 'completed', result });
        } catch (error) {
          currentRequest = undefined;
          if (!invalidated) post({ type: 'failed', error: controller.signal.aborted ? 'timeout'
            : error instanceof ModelRequestError ? error.code : 'unknown' });
        } finally {
          clearTimeout(timeout);
        }
      })();
      pageBatchTasks.set(tabId, task);
      void task.finally(() => {
        if (pageBatchTasks.get(tabId) === task) pageBatchTasks.delete(tabId);
      }).catch(() => undefined);
    });
  });

  const pendingTests = new Map<string, AbortController>();
  const balanceCacheKey = 'model:deepseek:balance';
  let balanceKeyRevision = 0;
  let cacheWriteTask: Promise<unknown> = Promise.resolve();

  // 缓存仅在当前会话保存
  function writeBalanceCache(value?: { keyHash: string; balances: Array<{ currency: 'CNY' | 'USD'; amount: string }> }) {
    const task = cacheWriteTask.then(() => value
      ? browser.storage.session.set({ [balanceCacheKey]: value })
      : browser.storage.session.remove(balanceCacheKey));
    cacheWriteTask = task.catch(() => undefined);
    return task;
  }

  browser.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !('model:apiKey:deepseek' in changes)) return;
    balanceKeyRevision++;
    void writeBalanceCache().catch(() => undefined);
  });

  async function hashApiKey(apiKey: string): Promise<string> {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(apiKey));
    return Array.from(new Uint8Array(digest), value => value.toString(16).padStart(2, '0')).join('');
  }

  async function getCachedDeepSeekBalance() {
    const revision = balanceKeyRevision;
    try {
      const apiKey = (await getModelApiKey('deepseek')).trim();
      if (!apiKey) return { ok: false as const };
      const keyHash = await hashApiKey(apiKey);
      await cacheWriteTask;
      const stored = await browser.storage.session.get(balanceCacheKey);
      const cached = stored[balanceCacheKey];
      if (revision !== balanceKeyRevision || !cached || typeof cached !== 'object'
        || !('keyHash' in cached) || cached.keyHash !== keyHash || !('balances' in cached)
        || !Array.isArray(cached.balances) || !cached.balances.length
        || !cached.balances.every(item => item && typeof item === 'object'
          && (item.currency === 'CNY' || item.currency === 'USD')
          && typeof item.amount === 'string' && /^-?\d+(\.\d+)?$/.test(item.amount))) return { ok: false as const };
      return { ok: true as const, balances: cached.balances as Array<{ currency: 'CNY' | 'USD'; amount: string }> };
    } catch {
      return { ok: false as const };
    }
  }

  // 密钥仅允许可信扩展页面读取
  const accessRestriction = browser.storage.local.setAccessLevel?.({ accessLevel: 'TRUSTED_CONTEXTS' });
  if (accessRestriction) void accessRestriction.catch(() => undefined);

  const paragraphHintKey = 'paragraph:first-hint-shown';
  let paragraphHintTask: Promise<unknown> = Promise.resolve();
  let paragraphHintLease: { tabId: number; token: string; expires: number } | undefined;
  browser.runtime.onMessage.addListener((message: unknown, sender) => {
    if (message && typeof message === 'object' && 'type' in message
      && (message.type === 'input-translation:hint' || message.type === 'input-translation:open-settings')) {
      const origin = inputSender(sender);
      if (!origin) return undefined;
      if (message.type === 'input-translation:open-settings') {
        return browser.tabs.create({ url: browser.runtime.getURL('/options.html#input') })
          .then(() => ({ ok: true })).catch(() => ({ ok: false }));
      }
      const action = 'action' in message ? message.action : undefined;
      const token = 'token' in message ? message.token : undefined;
      if (action !== 'claim' && action !== 'shown' && action !== 'release') return undefined;
      const task = inputHintTask.then(async () => {
        const ownsLease = () => inputHintLease?.tabId === origin.tabId && inputHintLease.frameId === origin.frameId
          && inputHintLease.url === origin.url && inputHintLease.token === token;
        if (action === 'release') {
          if (ownsLease()) inputHintLease = undefined;
          return { ok: true };
        }
        const [stored, settings, disabled, modelReady] = await Promise.all([
          browser.storage.local.get(inputHintKey), getInputTranslationSettings(),
          isSelectionSiteDisabled(origin.url, origin.tabUrl), resolveModel().then(() => true, () => false),
        ]);
        if (stored[inputHintKey] === true) return { ok: false, seen: true };
        if (!settings.enabled || disabled || !modelReady) return { ok: false };
        if (action === 'claim') {
          if (inputHintLease && inputHintLease.expires > Date.now()) return { ok: false };
          inputHintLease = { ...origin, token: crypto.randomUUID(), expires: Date.now() + 5000 };
          return { ok: true, token: inputHintLease.token, expires: inputHintLease.expires };
        }
        if (!ownsLease() || inputHintLease!.expires <= Date.now()) return { ok: false };
        await browser.storage.local.set({ [inputHintKey]: true });
        inputHintLease = undefined;
        return { ok: true };
      }).catch(() => ({ ok: false }));
      inputHintTask = task;
      return task;
    }

    if (message && typeof message === 'object' && 'type' in message
      && (message.type === inputTranslationSettingsMessage || message.type === inputTranslationFocus)) {
      const origin = inputSender(sender);
      if (!origin) return undefined;
      if (message.type === inputTranslationFocus) {
        const job = inputJobs.get(origin.tabId);
        if (job && job.frameId !== origin.frameId) job.cancel();
        return undefined;
      }
      return (async () => {
        const [settings, disabled, stored, messages, modelReady] = await Promise.all([
          getInputTranslationSettings(), isSelectionSiteDisabled(origin.url, origin.tabUrl),
          browser.storage.local.get(['interfaceLanguage', inputHintKey]), loadLocaleResources(),
          resolveModel().then(() => true, () => false),
        ]);
        return { settings, enabled: settings.enabled && !disabled, interfaceLanguage: stored.interfaceLanguage,
          messages, modelReady, hintSeen: stored[inputHintKey] === true };
      })().catch(() => undefined);
    }

    if (message && typeof message === 'object' && 'type' in message
      && (message.type === 'paragraph:settings' || message.type === 'paragraph:hint')) {
      const tabId = sender.tab?.id;
      if (sender.id !== browser.runtime.id || sender.frameId !== 0 || tabId === undefined
        || !sender.url || !URL.canParse(sender.url)) return undefined;
      const url = new URL(sender.url);
      if (!isSupportedPageUrl(url)) return undefined;
      if (message.type === 'paragraph:settings') return (async () => {
        const [enabled, disabled, settings, stored, messages, status] = await Promise.all([
          getSiteParagraphTranslation(url.hostname), isSiteDisabled(url.href),
          getTranslationLanguageSettings(browser.i18n.getUILanguage()),
          browser.storage.local.get(['interfaceLanguage', paragraphHintKey]),
          loadLocaleResources(), controlPageSession(tabId, 'status', url.href),
        ]);
        return { enabled: enabled && !disabled, target: settings.target, interfaceLanguage: stored.interfaceLanguage,
          messages, hintSeen: stored[paragraphHintKey] === true, paused: status.mode === 'full' && status.state !== 'idle' };
      })().catch(() => undefined);

      const action = 'action' in message ? message.action : undefined;
      const token = 'token' in message ? message.token : undefined;
      const task = paragraphHintTask.then(async () => {
        if (action === 'claim') {
          if ((await browser.storage.local.get(paragraphHintKey))[paragraphHintKey] === true) return { seen: true };
          if (paragraphHintLease && paragraphHintLease.expires > Date.now()) return undefined;
          paragraphHintLease = { tabId, token: crypto.randomUUID(), expires: Date.now() + 5000 };
          return { token: paragraphHintLease.token };
        }
        if (paragraphHintLease?.tabId !== tabId || paragraphHintLease.token !== token) return undefined;
        if (action === 'shown') await browser.storage.local.set({ [paragraphHintKey]: true });
        if (action === 'shown' || action === 'release') paragraphHintLease = undefined;
        return undefined;
      }).catch(() => undefined);
      paragraphHintTask = task;
      return task;
    }
    if (message && typeof message === 'object' && 'type' in message && message.type === pageOverviewResumed) {
      if (sender.id === browser.runtime.id && sender.frameId === 0 && sender.tab?.id !== undefined
        && sender.url && URL.canParse(sender.url)) startOverview(sender.tab.id, sender.url);
      return undefined;
    }
    if (message && typeof message === 'object' && 'type' in message
      && message.type === pagePillPositionMessage && 'position' in message) {
      if (sender.id !== browser.runtime.id || sender.tab?.id === undefined || sender.frameId !== 0
        || !sender.url || !URL.canParse(sender.url)) return undefined;
      const url = new URL(sender.url);
      if (!isSupportedPageUrl(url)) return undefined;
      const key = pagePillPositionKey(url.hostname);
      const { position } = message;
      if (position === null) return browser.storage.local.remove(key).then(() => true);
      if (isPagePillPosition(position)) return browser.storage.local.set({ [key]: position }).then(() => true);
      return undefined;
    }
    if (message && typeof message === 'object' && 'type' in message && message.type === 'translation-cache') {
      if (sender.id !== browser.runtime.id || sender.url?.split(/[?#]/)[0] !== browser.runtime.getURL('/options.html')) return undefined;
      return (async (): Promise<CacheManagementResult> => {
        if ('action' in message && message.action === 'summary') {
          const [summary, local, session] = await Promise.all([
            getTranslationCacheSummary(),
            browser.storage.local.getBytesInUse(null).catch(() => null),
            browser.storage.session.getBytesInUse(null).catch(() => null),
          ]);
          return { ok: true, action: 'summary', data: { ...summary, localBytes: local, sessionBytes: session } };
        }
        if ('action' in message && message.action === 'clear' && 'target' in message
          && message.target && typeof message.target === 'object' && 'scope' in message.target) {
          let target: CacheClearTarget;
          if (message.target.scope === 'all') target = { scope: 'all' };
          else if (message.target.scope === 'site' && 'site' in message.target && typeof message.target.site === 'string'
            && URL.canParse(message.target.site) && new URL(message.target.site).origin === message.target.site
            && ['https:', 'http:'].includes(new URL(message.target.site).protocol)) {
            target = { scope: 'site', site: message.target.site };
          } else return { ok: false, error: 'invalid' };
          return { ok: true, action: 'clear', removed: await clearTranslationCache(target) };
        }
        return { ok: false, error: 'invalid' };
      })().catch((): CacheManagementResult => {
        console.warn('Cache management operation failed');
        return { ok: false, error: 'storage' };
      });
    }
    if (isGlossaryRequest(message)) {
      if (sender.id !== browser.runtime.id || sender.url?.split(/[?#]/)[0] !== browser.runtime.getURL('/options.html')) return undefined;
      return runGlossaryRequest(message, getMenuMessages);
    }
    if (message && typeof message === 'object' && 'type' in message
      && (message.type === 'selection:settings' || message.type === 'selection:set-target')) {
      // 仅接受扩展内容脚本
      if (sender.id !== browser.runtime.id || sender.tab?.id === undefined || !sender.url) return undefined;
      const { url: frameUrl, tab } = sender;
      try {
        if (!isSupportedPageUrl(new URL(frameUrl))) return undefined;
      } catch {
        return undefined;
      }
      const target = 'target' in message ? message.target : undefined;
      if (message.type === 'selection:set-target' && !isTranslationLanguage(target)) {
        return Promise.resolve({ ok: false });
      }
      return (async () => {
        if (await isSelectionSiteDisabled(frameUrl, tab.url)) return { ok: true, siteDisabled: true };
        if (message.type === 'selection:set-target' && isTranslationLanguage(target)) {
          const settings = await getTranslationLanguageSettings(browser.i18n.getUILanguage());
          await saveTranslationLanguage('target', target, settings.recentTarget);
        }
        return getSelectionSettings(new URL(frameUrl).hostname, 'includeMessages' in message && message.includeMessages === true);
      })().catch(() => ({ ok: false }));
    }
    if (sender.url?.split(/[?#]/)[0] !== browser.runtime.getURL('/popup.html')) return undefined;
    if (sender.id === browser.runtime.id && message && typeof message === 'object' && 'type' in message
      && message.type === pageSessionControl && 'tabId' in message && typeof message.tabId === 'number'
      && 'url' in message && typeof message.url === 'string' && URL.canParse(message.url)
      && 'command' in message) {
      const { tabId, command, url } = message;
      if (command === 'start' || command === 'stop' || command === 'status') {
        return controlPageSession(tabId, command, url).catch(() => ({ error: 'unavailable' }));
      }
    }
    if (message && typeof message === 'object' && 'type' in message && message.type === 'model:balance') {
      return getDeepSeekBalance();
    }
    if (message && typeof message === 'object' && 'type' in message && message.type === 'model:cached-balance') {
      return getCachedDeepSeekBalance();
    }
    if (!isModelMessage(message)) return undefined;

    if (message.type === 'model:cancel-test') {
      pendingTests.get(message.requestId)?.abort();
      pendingTests.delete(message.requestId);
      return undefined;
    }

    return testModelConnection(message);
  });

  // 仅查询官方账户余额
  async function getDeepSeekBalance() {
    const revision = balanceKeyRevision;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8_000);
    try {
      const apiKey = (await getModelApiKey('deepseek')).trim();
      if (!apiKey) return { ok: false as const };
      const response = await fetch('https://api.deepseek.com/user/balance', {
        method: 'GET',
        headers: { Authorization: `Bearer ${apiKey}` },
        credentials: 'omit',
        redirect: 'error',
        signal: controller.signal,
      });
      if (!response.ok) return { ok: false as const };
      const body: unknown = await response.json();
      if (!body || typeof body !== 'object' || !('balance_infos' in body)
        || !Array.isArray(body.balance_infos) || !body.balance_infos.length) return { ok: false as const };
      const balances: Array<{ currency: 'CNY' | 'USD'; amount: string }> = [];
      for (const item of body.balance_infos) {
        if (!item || typeof item !== 'object' || (item.currency !== 'CNY' && item.currency !== 'USD')
          || typeof item.total_balance !== 'string' || !/^-?\d+(\.\d+)?$/.test(item.total_balance)) {
          return { ok: false as const };
        }
        balances.push({ currency: item.currency, amount: item.total_balance });
      }
      if (revision !== balanceKeyRevision || apiKey !== (await getModelApiKey('deepseek')).trim()) {
        return { ok: false as const };
      }
      const keyHash = await hashApiKey(apiKey);
      if (revision !== balanceKeyRevision) return { ok: false as const };
      await writeBalanceCache({ keyHash, balances }).catch(() => undefined);
      if (revision !== balanceKeyRevision) return { ok: false as const };
      return { ok: true as const, balances };
    } catch {
      return { ok: false as const };
    } finally {
      clearTimeout(timeout);
    }
  }

  async function testModelConnection(message: ModelTestMessage) {
    if (!isModelProviderId(message.providerId)) return { ok: false, error: 'model' satisfies ModelRequestErrorCode };
    const isCustom = message.providerId === 'custom';
    const controller = new AbortController();
    pendingTests.set(message.requestId, controller);
    const timeout = setTimeout(() => controller.abort(), isCustom ? 60_000 : 15_000);
    const startedAt = performance.now();

    try {
      const apiKey = await getModelApiKey(message.providerId);
      let config: ModelRequestConfig;
      if (message.providerId === 'custom') {
        const custom = await getCustomModelConfig();
        if (!isCustomModelConfigured(custom)) throw new ModelRequestError('config');
        config = {
          custom: true,
          endpoint: buildChatUrl(custom.baseUrl),
          model: custom.model.trim(),
          requestDefaults: { max_tokens: 1 },
        };
      } else {
        if (!apiKey) throw new ModelRequestError('auth');
        const provider = providersRegistry.providers[message.providerId];
        config = {
          endpoint: provider.endpoint,
          model: provider.defaultModel,
          requestDefaults: provider.requestDefaults,
        };
      }
      await requestModel(
        config,
        apiKey,
        [{ role: 'user', content: isCustom ? 'hi' : 'Reply with OK only.' }],
        controller.signal,
        isCustom,
      );
      return { ok: true as const, durationMs: Math.max(0, Math.round(performance.now() - startedAt)) };
    } catch (error) {
      return {
        ok: false as const,
        error: error instanceof ModelRequestError ? error.code : 'unknown' satisfies ModelRequestErrorCode,
      };
    } finally {
      clearTimeout(timeout);
      pendingTests.delete(message.requestId);
    }
  }
});
