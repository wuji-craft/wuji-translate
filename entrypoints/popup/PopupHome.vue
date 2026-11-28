<!--弹窗首页-->
<script setup lang="ts">
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { ChevronRight, CircleHelp, Cpu, Globe, Languages, LayoutTemplate } from '@lucide/vue';
import { PopoverContent, PopoverPortal, PopoverRoot, PopoverTrigger, RadioGroupRoot, RadioGroupItem, SwitchRoot, SwitchThumb } from 'reka-ui';
import type { DisplayMode, SiteRuleKey, SiteRules, TranslationLanguageSettings } from '@/shared/settings.types';
import type { SettingsPage, SiteStatus } from './usePopup';
import type { PageSessionStatus } from '@/shared/page-batch';
import { translationLanguageKey } from '@/shared/languages';

const props = defineProps<{
  displayMode: DisplayMode;
  displayStatus: 'loading' | 'ready' | 'error';
  savingDisplay: boolean;
  displaySaveFailed: boolean;
  hostname: string;
  siteStatus: SiteStatus;
  siteRules: SiteRules;
  siteDisabled: boolean;
  disabledParents: string;
  savingRule: boolean;
  ruleFeedback: string;
  pageSession: PageSessionStatus;
  pageShortcut: string;
  changingPageSession: boolean;
  pageSessionUnavailable: boolean;
  translationLanguages: TranslationLanguageSettings | null;
  translationStatus: 'loading' | 'ready' | 'error';
  autoSourceLabel: string;
  modelName: string;
  modelBalanceText: string;
  modelStatusReady: boolean;
  modelConfigured: boolean;
}>();

const emit = defineEmits<{
  changeDisplay: [value: unknown];
  retryDisplay: [];
  navigate: [page: SettingsPage];
  toggleRule: [rule: SiteRuleKey, value: boolean];
  toggleSite: [];
  retry: [];
  translate: [];
  restore: [];
}>();
const { t } = useI18n();
const displayAnimationEnabled = ref(false);
const canResume = computed(() => props.pageSession.state === 'stopped');
const actionDisabled = computed(() => props.siteStatus !== 'ready' || props.siteDisabled
  || props.savingRule || props.changingPageSession || props.savingDisplay);
const sessionActionKey = computed(() => {
  if (props.siteDisabled) return 'siteDisabled';
  if (props.pageSession.state === 'idle') return 'translateCurrentPage';
  return props.pageSession.applied > 0 ? 'pageSessionShowOriginal' : 'pageSessionCancel';
});
const paragraphStatusKey = computed(() => {
  if (props.siteDisabled || !props.siteRules.paragraph) return 'paragraphStatusOff';
  return 'paragraphStatusOn';
});
const sessionErrorKey = computed(() => {
  switch (props.pageSession.error) {
    case 'auth': return 'translationAuthFailed';
    case 'permission': return 'pageScopeTrialPermission';
    case 'balance': return 'pageScopeTrialBalance';
    case 'rate-limit': return 'pageScopeTrialRateLimit';
    case 'model': return 'pageScopeTrialModel';
    case 'network': return 'pageScopeTrialNetwork';
    case 'timeout': return 'pageScopeTrialTimeout';
    case 'invalid-response': return 'pageScopeTrialInvalid';
    case 'refused': return 'pageScopeTrialRefused';
    case 'budget': return 'pageScopeSegmentOverBudget';
    case 'settings-changed': return 'pageSessionSettingsChanged';
    case 'config': return 'modelTestError_config';
    case 'https-required': return 'modelTestError_https_required';
    default: return '';
  }
});

function changeDisplay(value: unknown) {
  displayAnimationEnabled.value = true;
  emit('changeDisplay', value);
}

const languageSummary = computed(() => {
  const settings = props.translationLanguages;
  if (props.translationStatus === 'loading') return t('languageDetectionPageLoading');
  if (props.translationStatus !== 'ready' || !settings) return t('settingNotConfigured');
  const source = settings.source === 'auto' ? props.autoSourceLabel : t(translationLanguageKey(settings.source));
  return `${source} → ${t(translationLanguageKey(settings.target))}`;
});
const ruleOptions = [
  { key: 'autoTranslate', labelKey: 'siteAutoTranslate' },
  // { key: 'floating', labelKey: 'siteFloating' },
  { key: 'selection', labelKey: 'siteSelection' },
  { key: 'paragraph', labelKey: 'siteParagraphTranslation' },
] as const;
</script>

<template>
  <main class="popup-content popup-home" aria-labelledby="popup-title">
    <div class="popup-group home-group">
      <button id="nav-model" class="popup-row popup-nav-button model-entry" type="button" @click="emit('navigate', 'model')">
        <span class="model-icon"><Cpu class="popup-icon" aria-hidden="true" /></span>
        <span class="home-row-copy">
          <span class="home-row-title">{{ t('modelSettings') }}</span>
          <span class="home-row-detail">{{ modelName }}</span>
        </span>
        <span v-if="modelStatusReady" class="model-status" :class="{ 'is-configured': modelConfigured }"><span aria-hidden="true">●</span> {{ modelBalanceText || t(modelConfigured ? 'modelConfiguredStatus' : 'modelUnconfiguredStatus') }}</span>
        <ChevronRight class="popup-icon home-chevron" aria-hidden="true" />
      </button>
    </div>

    <h2 id="global-preferences" class="home-section-title">{{ t('globalPreferences') }}</h2>
    <nav class="popup-group home-group" aria-labelledby="global-preferences">
      <button id="nav-translation" class="popup-row popup-nav-button" type="button" @click="emit('navigate', 'translation')">
        <Languages class="popup-icon" aria-hidden="true" />
        <span class="home-row-copy">{{ t('translationSettings') }}</span>
        <span class="home-row-value home-language-summary" :title="languageSummary">{{ languageSummary }}</span>
        <ChevronRight class="popup-icon home-chevron" aria-hidden="true" />
      </button>
      <div class="popup-row home-display-row" :aria-busy="displayStatus === 'loading' || savingDisplay">
        <LayoutTemplate class="popup-icon" aria-hidden="true" />
        <span id="display-mode-label" class="home-row-copy">{{ t('displaySettings') }}</span>
        <RadioGroupRoot
          class="display-mode-group"
          :class="{
            'is-saving': savingDisplay,
            'is-translation-only': displayMode === 'translation-only',
            'is-animated': displayAnimationEnabled,
          }"
          aria-labelledby="display-mode-label"
          orientation="horizontal"
          :model-value="displayMode"
          :disabled="displayStatus !== 'ready' || savingDisplay"
          @update:model-value="changeDisplay"
        >
          <span class="display-mode-slider" aria-hidden="true" />
          <RadioGroupItem value="bilingual" class="display-mode-option">{{ t('displayBilingual') }}</RadioGroupItem>
          <RadioGroupItem value="translation-only" class="display-mode-option">{{ t('displayTranslationOnly') }}</RadioGroupItem>
        </RadioGroupRoot>
        <p v-if="displayStatus === 'loading'" class="home-note display-feedback" role="status">{{ t('displayLoading') }}</p>
        <div v-else-if="displayStatus === 'error'" class="display-feedback">
          <p class="home-note" role="alert">{{ t('displayLoadFailed') }}</p>
          <button type="button" class="button-secondary" @click="emit('retryDisplay')">{{ t('retry') }}</button>
        </div>
        <p v-else-if="displaySaveFailed" class="home-note display-feedback" role="alert">{{ t('displaySaveFailed') }}</p>
      </div>
    </nav>

    <section aria-labelledby="current-site">
      <div class="home-site-heading">
        <h2 id="current-site" class="home-section-title">{{ t('currentSite') }}</h2>
        <span v-if="hostname" class="home-hostname" :title="hostname">
          <Globe class="popup-icon" aria-hidden="true" /><span>{{ hostname }}</span>
        </span>
        <button
          v-if="hostname"
          type="button"
          class="button-secondary home-site-toggle"
          :class="{ 'home-site-restore': siteDisabled }"
          :disabled="siteStatus !== 'ready' || savingRule"
          :aria-describedby="disabledParents ? 'site-restore-parents' : undefined"
          @click="emit('toggleSite')"
        >{{ t(siteDisabled ? 'siteRestore' : 'siteDisable') }}</button>
      </div>
      <div class="popup-group home-group" :class="{ 'site-rules-disabled': siteDisabled }" :aria-busy="siteStatus === 'loading' || savingRule">
        <div v-for="rule in ruleOptions" :key="rule.key" class="popup-row home-rule-row">
          <div class="site-rule-label">
            <label :for="`site-${rule.key}`">{{ t(rule.labelKey) }}</label>
            <PopoverRoot v-if="rule.key === 'autoTranslate'">
              <PopoverTrigger as-child>
                <button type="button" class="site-rule-help" :disabled="siteDisabled" :aria-label="t('siteAutoTranslateHelpLabel')">
                  <CircleHelp class="popup-icon" aria-hidden="true" />
                </button>
              </PopoverTrigger>
              <PopoverPortal>
                <PopoverContent class="site-rule-help-content" side="top" align="start"
                  :side-offset="6" :collision-padding="12" :aria-label="t('siteAutoTranslateHelpLabel')">
                  {{ t('siteAutoTranslateHelp') }}
                </PopoverContent>
              </PopoverPortal>
            </PopoverRoot>
          </div>
          <SwitchRoot
            :id="`site-${rule.key}`"
            class="site-switch"
            :aria-label="t(rule.labelKey)"
            :model-value="!siteDisabled && siteRules[rule.key]"
            :disabled="siteStatus !== 'ready' || savingRule || siteDisabled"
            @update:model-value="emit('toggleRule', rule.key, $event)"
          >
            <SwitchThumb class="site-switch-thumb" />
          </SwitchRoot>
        </div>
      </div>
      <div class="home-status">
        <p v-if="disabledParents" id="site-restore-parents" class="home-note">{{ t('siteRestoreParents', { hosts: disabledParents }) }}</p>
        <p v-if="siteStatus === 'loading'" class="home-note" role="status">{{ t('siteLoading') }}</p>
        <div v-else-if="siteStatus === 'error'">
          <p class="home-note" role="alert">{{ t('siteLoadFailed') }}</p>
          <button type="button" class="button-secondary" @click="emit('retry')">{{ t('retry') }}</button>
        </div>
        <template v-else>
          <p v-if="savingRule" class="home-note" role="status">{{ t('siteRuleSaving') }}</p>
          <p v-else-if="ruleFeedback === 'siteRuleSaveFailed'" class="home-note" role="alert">{{ t(ruleFeedback) }}</p>
          <p v-else-if="ruleFeedback" class="home-note" role="status">{{ t(ruleFeedback) }}</p>
        </template>
      </div>
    </section>
  </main>

  <footer class="popup-footer home-footer">
    <p v-if="siteStatus === 'unsupported'" id="page-unavailable" class="popup-hint" role="status">{{ t('siteUnsupported') }}</p>
    <template v-if="!siteDisabled">
      <p v-if="pageSessionUnavailable" class="popup-hint" role="alert">{{ t('pageSessionUnavailable') }}</p>
      <p v-else-if="pageSession.state === 'failed' && pageSession.error !== 'auth'" class="popup-hint" role="alert">{{ t('pageSessionFailed') }}</p>
      <p v-if="sessionErrorKey" class="popup-hint" :role="pageSession.error === 'auth' ? 'alert' : undefined">{{ t(sessionErrorKey) }}</p>
    </template>
    <div v-if="canResume" class="home-session-actions">
      <button type="button" class="button-primary home-translate" :disabled="actionDisabled" @click="emit('translate')">
        <span>{{ pageShortcut && !siteDisabled ? t('pageActionWithShortcut', { action: t('pageSessionResume'), shortcut: pageShortcut }) : t('pageSessionResume') }}</span>
      </button>
      <button type="button" class="button-secondary home-translate" :disabled="actionDisabled" @click="emit('restore')">
        <span>{{ t('pageSessionRestoreShort') }}</span>
      </button>
    </div>
    <button v-else type="button" class="button-primary home-translate" :aria-describedby="siteStatus === 'unsupported' ? 'page-unavailable' : undefined" :disabled="actionDisabled" @click="emit('translate')">
      <span>{{ pageShortcut && !siteDisabled ? t('pageActionWithShortcut', { action: t(sessionActionKey), shortcut: pageShortcut }) : t(sessionActionKey) }}</span>
    </button>
    <p v-if="siteStatus === 'ready'" class="home-note" role="status">{{ t(paragraphStatusKey) }}</p>
  </footer>
</template>
