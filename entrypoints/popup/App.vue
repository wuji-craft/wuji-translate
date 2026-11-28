<script lang="ts" setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { ArrowLeft, ArrowUpRight, Settings } from '@lucide/vue';
import { browser } from 'wxt/browser';
import { useI18n } from 'vue-i18n';
import PopupHome from './PopupHome.vue';
import TranslationSettings from '@/features/settings/TranslationSettings.vue';
import ModelSettings from '@/features/settings/ModelSettings.vue';
import { formatAutoDetectedLanguage } from '@/shared/languages';
import providersRegistry from '@/data/providers.json';
import { getCustomModelConfig, getModelApiKey, getSelectedModelProvider, type ModelProviderId } from '@/services/settings';
import { isCustomModelConfigured } from '@/services/translation/model-client';
import { usePopup, type SettingsPage } from './usePopup';

const { t } = useI18n();
const {
  pageShortcut,
  displayMode, displayStatus, savingDisplay, displaySaveFailed, loadDisplayMode, updateDisplayMode,
  hostname, siteStatus, siteRules, siteDisabled, disabledParents, savingRule, ruleFeedback,
  pageSession, changingPageSession, pageSessionUnavailable, loadSite, updateSiteRule, updateSiteDisabled, requestTranslation, restorePage,
  translationLanguages, translationStatus, savingTranslation, translationFeedback,
  loadTranslationLanguages, updateTranslationLanguage,
  pageDetection, pageDetectionState,
} = usePopup();
const autoSourceLabel = computed(() => formatAutoDetectedLanguage(
  pageDetection.value?.language ?? null,
  pageDetectionState.value === 'loading',
  t,
  pageDetectionState.value === 'page-loading',
));
// 页面状态不持久化
const currentPage = ref<'home' | SettingsPage>('home');
// 首页导航配置
const pages = [
  { id: 'model', titleKey: 'modelSettings' },
  { id: 'translation', titleKey: 'translationSettings' },
] as const;
// 导航焦点目标
const pageHeading = ref<HTMLHeadingElement | null>(null);
const openingMoreSettings = ref(false);
const moreSettingsOpenFailed = ref(false);

async function openMoreSettings() {
  if (openingMoreSettings.value) return;
  openingMoreSettings.value = true;
  moreSettingsOpenFailed.value = false;
  try {
    await browser.runtime.openOptionsPage();
  } catch (error) {
    moreSettingsOpenFailed.value = true;
    console.error('Failed to open options page', error);
  } finally {
    openingMoreSettings.value = false;
  }
}
const modelSettingsPage = ref<InstanceType<typeof ModelSettings> | null>(null);
const modelSummary = ref<{ providerId: ModelProviderId; modelName: string; configured: boolean }>({
  providerId: 'deepseek', modelName: providersRegistry.providers.deepseek.displayName, configured: false,
});
const modelStatusReady = ref(false);
const balanceState = ref<'idle' | 'loading' | 'success' | 'error'>('idle');
const balances = ref<Array<{ currency: 'CNY' | 'USD'; amount: string }>>([]);
let balanceRequestId = 0;
let summaryRequestId = 0;
const modelBalanceText = computed(() => {
  if (modelSummary.value.providerId !== 'deepseek' || !modelSummary.value.configured) return '';
  if (!balances.value.length) return '';
  return balances.value.map(item => `${item.currency === 'CNY' ? '¥' : '$'}${item.amount}`).join(' / ');
});

async function refreshDeepSeekBalance() {
  const requestId = ++balanceRequestId;
  balanceState.value = 'idle';
  if (currentPage.value !== 'home' || modelSummary.value.providerId !== 'deepseek' || !modelSummary.value.configured) {
    balances.value = [];
    return;
  }
  balanceState.value = 'loading';
  try {
    if (!balances.value.length) {
      try {
        const cached = await browser.runtime.sendMessage({ type: 'model:cached-balance' }) as
          { ok: true; balances: Array<{ currency: 'CNY' | 'USD'; amount: string }> } | { ok: false };
        if (requestId !== balanceRequestId) return;
        if (cached?.ok) balances.value = cached.balances;
      } catch {
        // 缓存失败仍查询接口
      }
    }
    if (requestId !== balanceRequestId) return;
    const result = await browser.runtime.sendMessage({ type: 'model:balance' }) as
      { ok: true; balances: Array<{ currency: 'CNY' | 'USD'; amount: string }> } | { ok: false };
    if (requestId !== balanceRequestId) return;
    if (result.ok) {
      balances.value = result.balances;
      balanceState.value = 'success';
    } else {
      balanceState.value = 'error';
    }
  } catch {
    if (requestId === balanceRequestId) balanceState.value = 'error';
  }
}

watch([currentPage, () => modelSummary.value.providerId, () => modelSummary.value.configured], refreshDeepSeekBalance);
function invalidateBalance(changes: Record<string, unknown>, area: string) {
  if (area !== 'local' || !('model:apiKey:deepseek' in changes)) return;
  balanceRequestId++;
  summaryRequestId++;
  balances.value = [];
  balanceState.value = 'idle';
  if (currentPage.value === 'home') {
    void refreshModelSummary().then(() => {
      if (balanceState.value === 'idle') void refreshDeepSeekBalance();
    });
  }
}
browser.storage.onChanged.addListener(invalidateBalance);
onBeforeUnmount(() => {
  balanceRequestId++;
  summaryRequestId++;
  browser.storage.onChanged.removeListener(invalidateBalance);
});

async function refreshModelSummary() {
  const requestId = ++summaryRequestId;
  try {
    const providerId = await getSelectedModelProvider();
    if (providerId === 'custom') {
      const custom = await getCustomModelConfig();
      if (requestId !== summaryRequestId) return;
      modelSummary.value = { providerId, modelName: custom.model.trim() ? `${t('modelCustomShort')} · ${custom.model.trim()}` : t('modelCustomName'), configured: isCustomModelConfigured(custom) };
      return;
    }
    const apiKey = await getModelApiKey(providerId);
    if (providerId === 'deepseek' && apiKey) {
      try {
        const cached = await browser.runtime.sendMessage({ type: 'model:cached-balance' }) as
          { ok: true; balances: Array<{ currency: 'CNY' | 'USD'; amount: string }> } | { ok: false };
        if (requestId !== summaryRequestId) return;
        if (cached?.ok) balances.value = cached.balances;
      } catch {
        // 缓存失败不阻断首页
      }
    }
    if (requestId !== summaryRequestId) return;
    modelSummary.value = { providerId, modelName: providersRegistry.providers[providerId].displayName, configured: Boolean(apiKey) };
  } catch {
    if (requestId !== summaryRequestId) return;
    modelSummary.value = { providerId: 'deepseek', modelName: providersRegistry.providers.deepseek.displayName, configured: false };
  } finally {
    if (requestId === summaryRequestId) modelStatusReady.value = true;
  }
}

function updateModelSummary(providerId: ModelProviderId, modelName: string, configured: boolean) {
  summaryRequestId++;
  modelStatusReady.value = true;
  modelSummary.value = { providerId, modelName, configured };
}

async function navigate(page: 'home' | SettingsPage) {
  // 返回时恢复焦点
  const previousPage = currentPage.value;
  if (previousPage === 'model' && page === 'home' && modelSettingsPage.value && !(await modelSettingsPage.value.saveBeforeLeave())) return;
  currentPage.value = page;
  await nextTick();
  if (page === 'home') {
    document.getElementById(`nav-${previousPage}`)?.focus();
  } else {
    pageHeading.value?.focus();
  }
}

onMounted(refreshModelSummary);
</script>

<template>
  <div class="popup-shell">
    <header class="popup-header" :class="{ 'popup-header-home': currentPage === 'home' }">
      <img v-if="currentPage === 'home'" class="popup-brandmark" src="/icon/128.png" alt="" width="28" height="28" />
      <button
        v-if="currentPage !== 'home'"
        type="button"
        class="icon-button"
        :aria-label="t('backToHome')"
        @click="navigate('home')"
      >
        <ArrowLeft class="popup-icon" aria-hidden="true" />
      </button>
      <h1 id="popup-title" ref="pageHeading" tabindex="-1">
        {{ currentPage === 'home' ? t('extName') : t(pages.find(page => page.id === currentPage)!.titleKey) }}
      </h1>
      <a
        v-if="currentPage === 'home'"
        class="popup-source-link"
        href="https://github.com/wuji-craft/wuji-translate"
        target="_blank"
        rel="noopener noreferrer"
        :aria-label="t('popupOpenSourceLabel')"
      >
        <svg class="popup-source-icon" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          <path d="M12 .75a11.25 11.25 0 0 0-3.558 21.923c.563.104.768-.244.768-.542 0-.267-.01-.974-.015-1.913-3.13.68-3.79-1.509-3.79-1.509-.512-1.3-1.25-1.646-1.25-1.646-1.023-.7.078-.686.078-.686 1.13.08 1.725 1.16 1.725 1.16 1.005 1.722 2.638 1.225 3.28.937.102-.728.393-1.225.715-1.507-2.499-.284-5.126-1.25-5.126-5.563 0-1.229.44-2.233 1.16-3.02-.116-.284-.503-1.428.11-2.977 0 0 .944-.302 3.094 1.154A10.78 10.78 0 0 1 12 6.183c.956.004 1.918.13 2.817.378 2.148-1.456 3.09-1.154 3.09-1.154.615 1.55.228 2.693.112 2.977.722.787 1.158 1.791 1.158 3.02 0 4.324-2.632 5.276-5.14 5.554.404.35.765 1.042.765 2.1 0 1.516-.014 2.74-.014 3.113 0 .3.203.65.774.54A11.25 11.25 0 0 0 12 .75Z" />
        </svg>
        <span>{{ t('popupOpenSource') }}</span>
        <ArrowUpRight class="popup-source-icon" aria-hidden="true" />
      </a>
      <span v-if="currentPage === 'translation'" class="translation-scope">{{ t('translationGlobal') }}</span>
      <button v-if="currentPage === 'home'" type="button" class="more-settings" :disabled="openingMoreSettings" @click="openMoreSettings">
        <Settings class="popup-icon" aria-hidden="true" />
        {{ t('moreSettings') }}
      </button>
    </header>

    <p v-if="currentPage === 'home' && moreSettingsOpenFailed" class="popup-hint header-notice" role="alert">{{ t('moreSettingsOpenFailed') }}</p>

    <PopupHome
      v-if="currentPage === 'home'"
      :display-mode="displayMode"
      :display-status="displayStatus"
      :saving-display="savingDisplay"
      :display-save-failed="displaySaveFailed"
      :hostname="hostname"
      :site-status="siteStatus"
      :site-rules="siteRules"
      :site-disabled="siteDisabled"
      :disabled-parents="disabledParents"
      :saving-rule="savingRule"
      :rule-feedback="ruleFeedback"
      :page-session="pageSession"
      :page-shortcut="pageShortcut"
      :changing-page-session="changingPageSession"
      :page-session-unavailable="pageSessionUnavailable"
      :translation-languages="translationLanguages"
      :translation-status="translationStatus"
      :auto-source-label="autoSourceLabel"
      :model-name="modelSummary.modelName"
      :model-balance-text="modelBalanceText"
      :model-status-ready="modelStatusReady"
      :model-configured="modelSummary.configured"
      @change-display="updateDisplayMode"
      @retry-display="loadDisplayMode"
      @navigate="navigate"
      @toggle-rule="updateSiteRule"
      @toggle-site="updateSiteDisabled"
      @retry="loadSite"
      @translate="requestTranslation"
      @restore="restorePage"
    />

    <ModelSettings
      v-else-if="currentPage === 'model'"
      ref="modelSettingsPage"
      @summary-change="updateModelSummary"
    />

    <TranslationSettings
      v-else-if="currentPage === 'translation'"
      :settings="translationLanguages"
      :status="translationStatus"
      :saving="savingTranslation"
      :feedback="translationFeedback"
      :auto-source-label="autoSourceLabel"
      :detection-state="pageDetectionState"
      @change="updateTranslationLanguage"
      @retry="loadTranslationLanguages"
    />
  </div>
</template>
