<!--翻译设置-->
<script setup lang="ts">
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { Check, ChevronDown } from '@lucide/vue';
import TranslationLanguagePicker from '@/utils/TranslationLanguagePicker.vue';
import { isTranslationLanguage, translationLanguageKey, type SourceLanguageCode } from '@/shared/languages';
import type { TranslationLanguageField, TranslationLanguageSettings } from '@/shared/settings.types';
import type { DetectionState } from '@/services/language-detection'; 

const props = defineProps<{
  settings: TranslationLanguageSettings | null;
  status: 'loading' | 'ready' | 'error';
  saving: boolean;
  feedback: string;
  autoSourceLabel: string;
  detectionState: DetectionState;
}>();
const emit = defineEmits<{
  change: [field: TranslationLanguageField, value: SourceLanguageCode];
  retry: [];
}>();
const { t } = useI18n();
const activeField = ref<TranslationLanguageField | null>(null);
const lastField = ref<TranslationLanguageField>('source');
const fields = [
  { key: 'source', labelKey: 'sourceLanguage' },
  { key: 'target', labelKey: 'targetLanguage' },
] as const;
const selectedValue = computed(() => activeField.value && props.settings ? props.settings[activeField.value] : undefined);
const detectionFeedbackKey = computed(() => {
  if (props.settings?.source !== 'auto') return '';
  if (props.detectionState === 'unknown') return 'languageDetectionUnknown';
  if (props.detectionState === 'unsupported') return 'languageDetectionUnsupported';
  if (props.detectionState === 'error') return 'languageDetectionFailed';
  return '';
});
function openPicker(field: TranslationLanguageField) {
  if (props.status !== 'ready' || props.saving) return;
  lastField.value = field;
  activeField.value = field;
}

function selectLanguage(value: unknown) {
  const field = activeField.value;
  if (!field || props.saving) return;
  if (!isTranslationLanguage(value) && !(field === 'source' && value === 'auto')) return;
  emit('change', field, value as SourceLanguageCode);
  activeField.value = null;
}

function restoreFieldFocus(event: Event) {
  event.preventDefault();
  document.getElementById(`translation-${lastField.value}`)?.focus();
}

// 关闭后回到原入口
function setPickerOpen(open: boolean) {
  if (!open) activeField.value = null;
}
</script>

<template>
  <main class="popup-content translation-settings" aria-labelledby="popup-title">
    <p class="translation-intro">{{ t('translationLanguageIntro') }}</p>
    <p v-if="status === 'loading'" class="home-note" role="status">{{ t('translationLanguageLoading') }}</p>
    <div v-if="status === 'error'" class="translation-load-error">
      <p class="home-note" role="alert">{{ t('translationLanguageLoadFailed') }}</p>
      <button type="button" class="button-secondary" @click="emit('retry')">{{ t('retry') }}</button>
    </div>
    <section class="popup-group translation-form" :aria-busy="status === 'loading' || saving">
      <div v-for="field in fields" :key="field.key" class="translation-field">
        <label :id="`translation-${field.key}-label`" :for="`translation-${field.key}`">{{ t(field.labelKey) }}</label>
        <button
          :id="`translation-${field.key}`"
          type="button"
          class="language-select-trigger translation-language-trigger"
          :aria-labelledby="`translation-${field.key}-label`"
          aria-haspopup="dialog"
          :aria-expanded="activeField === field.key"
          :disabled="status !== 'ready' || saving"
          @click="openPicker(field.key)"
        >
          <span>{{ settings && status === 'ready' ? (field.key === 'source' && settings.source === 'auto' ? autoSourceLabel : t(translationLanguageKey(settings[field.key]))) : t('settingNotConfigured') }}</span>
          <ChevronDown class="popup-icon" aria-hidden="true" />
        </button>
      </div>
    </section>
    <p v-if="detectionFeedbackKey" class="translation-intro" role="status">{{ t(detectionFeedbackKey) }}</p>
  </main>

  <footer class="popup-footer translation-footer" aria-live="polite">
    <p v-if="saving" class="home-note">{{ t('translationSaving') }}</p>
    <p v-else-if="feedback === 'translationSaveFailed'" class="home-note" role="alert">{{ t(feedback) }}</p>
    <p v-else-if="status === 'ready'" class="home-note"><Check class="popup-icon" aria-hidden="true" />{{ t('translationSaved') }}</p>
  </footer>

  <TranslationLanguagePicker
    :open="activeField !== null"
    :field="activeField ?? lastField"
    :model-value="selectedValue"
    :recent="activeField === 'source' ? settings?.recentSource ?? [] : settings?.recentTarget ?? []"
    :disabled="saving"
    @update:open="setPickerOpen"
    @select="selectLanguage"
    @close-auto-focus="restoreFieldFocus"
  />
</template>
