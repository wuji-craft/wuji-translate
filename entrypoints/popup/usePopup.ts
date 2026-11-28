/**
 * 弹窗状态与操作
 * 识别当前网站，读取和保存网站开关
 * 管理网站开关、翻译语言及其加载、保存反馈
 */
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { browser } from 'wxt/browser';
import { pageSessionControl, type PageSessionCommand, type PageSessionStatus } from '@/shared/page-batch';
import { isSupportedPageUrl } from '@/shared/page-support';
import {
  defaultSiteRules, getChangedSiteDisabledHosts, getDisplayMode, getSiteDisabledHosts, getSiteRules,
  getTranslationLanguageSettings, hasSiteDisabledChange, saveDisplayMode, saveSiteRule, saveTranslationLanguage, setSiteDisabled,
} from '@/services/settings';
import type { SourceLanguageCode } from '@/shared/languages';
import { isDisplayMode, type DisplayMode, type TranslationLanguageField, type TranslationLanguageSettings } from '@/shared/settings.types';
import type { SiteRuleKey, SiteRules } from '@/shared/settings.types';
import { detectPageLanguage, type DetectionResult, type DetectionState } from '@/services/language-detection';

export type SettingsPage = 'model' | 'translation';
export type SiteStatus = 'loading' | 'ready' | 'unsupported' | 'error';

export function usePopup() {
  const pageShortcut = ref('');
  const displayMode = ref<DisplayMode>('bilingual');
  const displayStatus = ref<'loading' | 'ready' | 'error'>('loading');
  const savingDisplay = ref(false);
  const displaySaveFailed = ref(false);
  const hostname = ref('');
  const siteStatus = ref<SiteStatus>('loading');
  const siteRules = ref<SiteRules>({ ...defaultSiteRules });
  const siteDisabledHosts = ref<string[]>([]);
  const siteDisabled = computed(() => siteDisabledHosts.value.length > 0);
  const disabledParents = computed(() => siteDisabledHosts.value.filter(host => host !== hostname.value.replace(/\.$/u, '')).join(', '));
  const savingRule = ref(false);
  const ruleFeedback = ref<'siteRuleSaved' | 'siteRuleSaveFailed' | ''>('');
  const pageSession = ref<PageSessionStatus>({ state: 'idle', applied: 0, skipped: 0 });
  const changingPageSession = ref(false);
  const pageSessionUnavailable = ref(false);
  const translationLanguages = ref<TranslationLanguageSettings | null>(null);
  const translationStatus = ref<'loading' | 'ready' | 'error'>('loading');
  const savingTranslation = ref(false);
  const translationFeedback = ref<'translationSaved' | 'translationSaveFailed' | ''>('');
  const pageDetection = ref<DetectionResult | null>(null);
  const pageDetectionState = ref<DetectionState>('idle');
  let detectionRequestId = 0;
  let siteRequestId = 0;
  let siteDisabledRequestId = 0;
  let observedTabId: number | null = null;
  let observedUrl: string | undefined;
  let sessionRequestId = 0;
  let pollingSession = false;
  let sessionPoll: number | undefined;

  async function loadPageShortcut() {
    try {
      const [commands, platform] = await Promise.all([
        browser.commands.getAll(),
        browser.runtime.getPlatformInfo(),
      ]);
      const shortcut = commands.find(command => command.name === 'translate-page')?.shortcut ?? '';
      pageShortcut.value = platform.os === 'mac'
        ? shortcut.replace(/MacCtrl|Ctrl|Control|Alt|Option|Shift|Command|Meta/g, key => ({
          MacCtrl: '⌃', Ctrl: '⌃', Control: '⌃', Alt: '⌥', Option: '⌥', Shift: '⇧', Command: '⌘', Meta: '⌘',
        })[key] ?? key)
        : shortcut;
    } catch {
      pageShortcut.value = '';
      console.warn('读取快捷键失败');
    }
  }

  function clearPageDetection(nextState: 'idle' | 'page-loading' = 'idle') {
    detectionRequestId++;
    pageDetection.value = null;
    pageDetectionState.value = nextState;
  }

  async function refreshPageDetection(tabId: number, url: string) {
    const requestId = ++detectionRequestId;
    pageDetection.value = null;
    pageDetectionState.value = 'loading';
    const result = await detectPageLanguage(tabId);
    if (requestId !== detectionRequestId) return;
    try {
      const current = await browser.tabs.get(tabId);
      if (requestId !== detectionRequestId) return;
      if (current.url !== url || current.status === 'loading') {
        clearPageDetection(current.status === 'loading' ? 'page-loading' : 'idle');
        return;
      }
      pageDetection.value = result;
      pageDetectionState.value = result.status;
    } catch {
      if (requestId === detectionRequestId) {
        pageDetection.value = null;
        pageDetectionState.value = 'error';
      }
    }
  }

  function handleTabUpdated(tabId: number, change: { url?: string; status?: string }) {
    if (tabId !== observedTabId) return;
    if (change.url || change.status === 'loading') {
      siteRequestId++;
      sessionRequestId++;
      changingPageSession.value = false;
      clearPageDetection('page-loading');
      // 等待新文档加载，避免使用旧域名执行操作
      siteStatus.value = 'loading';
      hostname.value = '';
    }
    if (change.status === 'complete' || (change.url && change.status !== 'loading')) void loadSite();
  }

  async function loadDisplayMode() {
    displayStatus.value = 'loading';
    displaySaveFailed.value = false;
    try {
      displayMode.value = await getDisplayMode();
      displayStatus.value = 'ready';
    } catch {
      displayStatus.value = 'error';
    }
  }

  async function updateDisplayMode(value: unknown) {
    if (displayStatus.value !== 'ready' || savingDisplay.value
      || !isDisplayMode(value) || value === displayMode.value) return;
    savingDisplay.value = true;
    displaySaveFailed.value = false;
    try {
      await saveDisplayMode(value);
      displayMode.value = value;
    } catch {
      displaySaveFailed.value = true;
    } finally {
      savingDisplay.value = false;
    }
  }

  async function loadTranslationLanguages() {
    translationStatus.value = 'loading';
    translationFeedback.value = '';
    try {
      translationLanguages.value = await getTranslationLanguageSettings(browser.i18n.getUILanguage());
      translationStatus.value = 'ready';
    } catch {
      translationStatus.value = 'error';
    }
  }

  async function updateTranslationLanguage(field: TranslationLanguageField, value: SourceLanguageCode) {
    if (translationStatus.value !== 'ready' || !translationLanguages.value || savingTranslation.value) return;
    savingTranslation.value = true;
    translationFeedback.value = '';
    const recentKey = field === 'source' ? 'recentSource' : 'recentTarget';
    try {
      const recent = await saveTranslationLanguage(field, value, translationLanguages.value[recentKey]);
      translationLanguages.value = { ...translationLanguages.value, [field]: value, [recentKey]: recent };
      translationFeedback.value = 'translationSaved';
    } catch {
      translationFeedback.value = 'translationSaveFailed';
    } finally {
      savingTranslation.value = false;
    }
  }

  async function loadSite() {
    const requestId = ++siteRequestId;
    clearPageDetection();
    siteStatus.value = 'loading';
    hostname.value = '';
    siteDisabledHosts.value = [];
    ruleFeedback.value = '';
    sessionRequestId++;
    pageSession.value = { state: 'idle', applied: 0, skipped: 0 };
    pageSessionUnavailable.value = false;
    changingPageSession.value = false;
    try {
      const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
      if (requestId !== siteRequestId) return;
      observedTabId = tab?.id ?? null;
      observedUrl = tab?.url;
      if (!tab?.url) {
        siteStatus.value = 'unsupported';
        return;
      }
      const url = new URL(tab.url);
      if (!isSupportedPageUrl(url)) {
        siteStatus.value = 'unsupported';
        return;
      }
      // 不合并子域名，不存储路径和查询参数
      hostname.value = url.hostname;
      // 检测与设置读取独立，互不阻塞
      if (tab.status === 'loading') pageDetectionState.value = 'page-loading';
      else if (tab.id !== undefined) void refreshPageDetection(tab.id, tab.url);
      const [rules, availabilityLoaded] = await Promise.all([getSiteRules(url.hostname), refreshSiteDisabled(tab.url)]);
      if (requestId !== siteRequestId || !availabilityLoaded) return;
      siteRules.value = rules;
      siteStatus.value = 'ready';
      if (tab.status !== 'loading' && !siteDisabled.value) {
        changingPageSession.value = true;
        await readPageSession('status');
        if (requestId === siteRequestId) changingPageSession.value = false;
      }
    } catch {
      if (requestId === siteRequestId) siteStatus.value = 'error';
    }
  }

  async function refreshSiteDisabled(url: string) {
    const requestId = ++siteDisabledRequestId;
    const siteId = siteRequestId;
    try {
      const hosts = await getSiteDisabledHosts(url);
      if (requestId !== siteDisabledRequestId || siteId !== siteRequestId) return true;
      siteDisabledHosts.value = hosts;
      if (!hosts.length) return true;

      sessionRequestId++;
      pageSession.value = { state: 'idle', applied: 0, skipped: 0 };
      pageSessionUnavailable.value = false;
      changingPageSession.value = false;
      return true;
    } catch {
      if (requestId !== siteDisabledRequestId || siteId !== siteRequestId) return true;
      siteStatus.value = 'error';
      return false;
    }
  }

  function handleSiteDisabledChange(changes: Record<string, unknown>, area: string) {
    const url = observedUrl;
    if (area !== 'local' || !url || !URL.canParse(url)) return;
    const hosts = getChangedSiteDisabledHosts(changes);
    if (hosts.length && hasSiteDisabledChange(url, hosts)) void refreshSiteDisabled(url);
  }

  async function updateSiteDisabled() {
    const url = observedUrl;
    if (!url || siteStatus.value !== 'ready' || savingRule.value) return;
    const requestId = siteRequestId;
    savingRule.value = true;
    ruleFeedback.value = '';
    try {
      await setSiteDisabled(url, !siteDisabled.value);
      if (requestId === siteRequestId) await refreshSiteDisabled(url);
    } catch {
      if (requestId === siteRequestId) ruleFeedback.value = 'siteRuleSaveFailed';
    } finally {
      savingRule.value = false;
    }
  }

  async function updateSiteRule(rule: SiteRuleKey, value: boolean) {
    if (siteStatus.value !== 'ready' || siteDisabled.value || savingRule.value) return;
    const savedHostname = hostname.value;
    const requestId = siteRequestId;
    savingRule.value = true;
    ruleFeedback.value = '';
    try {
      // 写入成功后才更新界面
      await saveSiteRule(savedHostname, rule, value);
      if (requestId !== siteRequestId || hostname.value !== savedHostname) return;
      siteRules.value = { ...siteRules.value, [rule]: value };
      ruleFeedback.value = rule === 'floating' ? 'siteRuleSaved' : '';
    } catch {
      if (requestId === siteRequestId) ruleFeedback.value = 'siteRuleSaveFailed';
    } finally {
      savingRule.value = false;
    }
  }

  async function readPageSession(command: PageSessionCommand) {
    const tabId = observedTabId;
    const url = observedUrl;
    if (tabId === null || !url || siteStatus.value !== 'ready' || siteDisabled.value) return;
    const requestId = ++sessionRequestId;
    try {
      const result = await browser.runtime.sendMessage({ type: pageSessionControl, command, tabId, url });
      if (requestId !== sessionRequestId) return;
      if (!result || typeof result !== 'object' || !('state' in result)) {
        if (command === 'start' || command === 'stop') pageSessionUnavailable.value = true;
        return;
      }
      pageSession.value = result as PageSessionStatus;
      return pageSession.value;
    } catch {
      if (requestId === sessionRequestId && (command === 'start' || command === 'stop')) pageSessionUnavailable.value = true;
    } finally {
      if (requestId === sessionRequestId && command !== 'status') changingPageSession.value = false;
    }
  }

  function runPageCommand(command: PageSessionCommand) {
    if (siteStatus.value !== 'ready' || siteDisabled.value || savingRule.value || observedTabId === null
      || !observedUrl || changingPageSession.value || savingDisplay.value) return;
    changingPageSession.value = true;
    pageSessionUnavailable.value = false;
    void readPageSession(command);
  }

  function requestTranslation() {
    const state = pageSession.value.state;
    runPageCommand(state === 'idle' || state === 'stopped' ? 'start' : 'stop');
  }

  function restorePage() {
    runPageCommand('stop');
  }

  onMounted(loadPageShortcut);
  onMounted(loadDisplayMode);
  onMounted(loadSite);
  onMounted(loadTranslationLanguages);
  onMounted(() => {
    browser.tabs.onUpdated.addListener(handleTabUpdated);
    browser.storage.onChanged.addListener(handleSiteDisabledChange);
    sessionPoll = window.setInterval(() => {
      if (siteDisabled.value || (pageSession.value.state === 'idle' && !siteRules.value.autoTranslate)
        || changingPageSession.value || pollingSession) return;
      pollingSession = true;
      void readPageSession('status').finally(() => { pollingSession = false; });
    }, 450);
  });
  onBeforeUnmount(() => {
    browser.tabs.onUpdated.removeListener(handleTabUpdated);
    browser.storage.onChanged.removeListener(handleSiteDisabledChange);
    siteRequestId++;
    sessionRequestId++;
    if (sessionPoll !== undefined) window.clearInterval(sessionPoll);
    clearPageDetection();
  });

  return {
    pageShortcut,
    displayMode, displayStatus, savingDisplay, displaySaveFailed, loadDisplayMode, updateDisplayMode,
    hostname, siteStatus, siteRules, siteDisabled, disabledParents, savingRule, ruleFeedback,
    pageSession, changingPageSession, pageSessionUnavailable, loadSite, updateSiteRule, updateSiteDisabled, requestTranslation, restorePage,
    translationLanguages, translationStatus, savingTranslation, translationFeedback,
    loadTranslationLanguages, updateTranslationLanguage,
    pageDetection, pageDetectionState,
  };
}
