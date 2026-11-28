<!--更多设置-->
<script setup lang="ts">
import { ref } from 'vue';
import { Check, ChevronDown, Globe } from '@lucide/vue';
import {
  SelectContent, SelectItem, SelectItemIndicator, SelectItemText,
  SelectPortal, SelectRoot, SelectTrigger, SelectValue, SelectViewport,
} from 'reka-ui';
import { browser } from 'wxt/browser';
import { useI18n } from 'vue-i18n';
import { languages, languagePreference, setLanguagePreference } from '@/i18n';
import { pages, type OptionsPageId } from './pages';

defineProps<{ activePage: OptionsPageId }>();
const emit = defineEmits<{ navigate: [page: OptionsPageId] }>();
const { t } = useI18n();
const version = browser.runtime.getManifest().version;
const languageOptions = [
  { code: 'system', labelKey: 'followBrowser' },
  ...languages,
] as const;
const savingLanguage = ref(false);
const languageSaveFailed = ref(false);

async function changeLanguage(value: unknown) {
  const option = languageOptions.find(item => item.code === value);
  if (!option || option.code === languagePreference.value || savingLanguage.value) return;

  savingLanguage.value = true;
  languageSaveFailed.value = false;
  try {
    await setLanguagePreference(option.code);
  } catch {
    languageSaveFailed.value = true;
  } finally {
    savingLanguage.value = false;
  }
}
</script>

<template>
  <aside class="sidebar" :aria-label="t('optionsNavigation')">
    <div class="brand">
      <img src="/icon/128.png" alt="" width="28" height="28" />
      <span class="brand-name">{{ t('extName') }}</span>
    </div>
    <div class="nav-label">{{ t('moreSettings') }}</div>
    <nav :aria-label="t('optionsNavigation')">
      <a
        v-for="page in pages"
        :key="page.id"
        class="nav-item"
        :href="`#${page.id}`"
        :aria-current="activePage === page.id ? 'page' : undefined"
        @click.prevent="emit('navigate', page.id)"
      >
        <component :is="page.icon" aria-hidden="true" />
        {{ t(page.titleKey) }}
      </a>
    </nav>
    <div class="sidebar-footer">
      <div class="footer-rule" />
      <div class="sidebar-footer-row">
        <SelectRoot
          :model-value="languagePreference"
          :disabled="savingLanguage"
          @update:model-value="changeLanguage"
        >
          <SelectTrigger
            class="sidebar-language-trigger"
            :aria-label="t('interfaceLanguage')"
            :aria-busy="savingLanguage"
          >
            <Globe aria-hidden="true" />
            <span class="sidebar-language-label">
              {{ t('interfaceLanguage') }}
              <SelectValue />
            </span>
            <ChevronDown aria-hidden="true" />
          </SelectTrigger>
          <SelectPortal>
            <SelectContent
              class="sidebar-language-menu"
              position="popper"
              side="top"
              align="start"
              :side-offset="6"
              :collision-padding="12"
            >
              <SelectViewport class="sidebar-language-viewport">
                <SelectItem
                  v-for="option in languageOptions"
                  :key="option.code"
                  :value="option.code"
                  class="sidebar-language-option"
                >
                  <SelectItemText>{{ t(option.labelKey) }}</SelectItemText>
                  <SelectItemIndicator><Check aria-hidden="true" /></SelectItemIndicator>
                </SelectItem>
              </SelectViewport>
            </SelectContent>
          </SelectPortal>
        </SelectRoot>
        <span class="version">v{{ version }}</span>
      </div>
      <p v-if="languageSaveFailed" class="sidebar-language-error" role="alert">
        {{ t('saveFailed') }}
      </p>
    </div>
  </aside>
</template>
