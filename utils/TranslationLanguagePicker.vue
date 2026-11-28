<!--语言选择器-->
<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { Check, Search, X } from '@lucide/vue';
import {
  ComboboxContent, ComboboxGroup, ComboboxInput, ComboboxItem, ComboboxItemIndicator,
  ComboboxLabel, ComboboxRoot,
  DialogClose, DialogContent, DialogDescription, DialogOverlay, DialogPortal, DialogRoot, DialogTitle,
} from 'reka-ui';
import {
  isTranslationLanguage, normalizeLanguageSearch, translationLanguageCodes, translationLanguageKey,
  type SourceLanguageCode, type TranslationLanguageCode,
} from '@/shared/languages';
import type { TranslationLanguageField } from '@/shared/settings.types';

const props = defineProps<{
  open: boolean;
  field: TranslationLanguageField;
  modelValue: SourceLanguageCode | undefined;
  recent: TranslationLanguageCode[];
  disabled: boolean;
  portalContainer?: HTMLElement;
  desktopWidth?: number;
}>();
const emit = defineEmits<{
  'update:open': [value: boolean];
  select: [value: SourceLanguageCode];
  'close-auto-focus': [event: Event];
}>();
const { t, locale, getLocaleMessage } = useI18n();
const query = ref('');
const searchElement = ref<HTMLElement | null>(null);
const commonCodes: TranslationLanguageCode[] = ['zh-CN', 'zh-TW', 'en', 'ja', 'ko', 'fr', 'de', 'es', 'pt', 'ru', 'ar'];

watch(() => props.open, open => {
  if (open) query.value = '';
});
const languageOptions = computed(() => {
  const englishMessages = getLocaleMessage('en') as Record<string, string>;
  const chineseMessages = getLocaleMessage('zh-CN') as Record<string, string>;
  return translationLanguageCodes.map(code => {
    const key = translationLanguageKey(code);
    return {
      code,
      label: t(key),
      english: englishMessages[key] ?? code,
      search: normalizeLanguageSearch([code, englishMessages[key], chineseMessages[key]].join(' ')),
    };
  });
});
const optionGroups = computed(() => {
  const search = normalizeLanguageSearch(query.value);
  const remaining = new Map(languageOptions.value.map(option => [option.code, option]));
  const groups: { key: string; labelKey: string; options: { code: SourceLanguageCode; label: string; english: string }[] }[] = [];
  if (props.field === 'source') {
    const english = getLocaleMessage('en') as Record<string, string>;
    const chinese = getLocaleMessage('zh-CN') as Record<string, string>;
    const searchNames = [english.translationAutoDetect, chinese.translationAutoDetect, 'auto'].join(' ');
    if (!search || normalizeLanguageSearch(searchNames).includes(search)) {
      groups.push({ key: 'auto', labelKey: '', options: [{ code: 'auto', label: t('translationAutoDetect'), english: '' }] });
    }
  }
  function addGroup(key: string, labelKey: string, codes: readonly TranslationLanguageCode[]) {
    const options = [];
    for (const code of codes) {
      const option = remaining.get(code);
      if (!option) continue;
      remaining.delete(code);
      if (!search || option.search.includes(search)) options.push(option);
    }
    if (options.length) groups.push({ key, labelKey, options });
  }
  addGroup('recent', 'languageRecent', props.recent);
  addGroup('common', 'languageCommon', commonCodes);
  const otherCodes = [...remaining.values()].sort((a, b) => a.label.localeCompare(b.label, locale.value)).map(option => option.code);
  addGroup('all', 'languageAll', otherCodes);
  return groups;
});

function selectLanguage(value: unknown) {
  if (props.disabled) return;
  if (!isTranslationLanguage(value) && !(props.field === 'source' && value === 'auto')) return;
  emit('select', value as SourceLanguageCode);
}

async function focusLanguageSearch(event: Event) {
  event.preventDefault();
  await nextTick();
  searchElement.value?.querySelector('input')?.focus();
}
</script>

<template>
  <DialogRoot :open="open" @update:open="emit('update:open', $event)">
    <DialogPortal :to="portalContainer">
      <DialogOverlay class="translation-picker-overlay" :class="{ 'is-contained': portalContainer }" />
      <DialogContent class="translation-picker" :class="{ 'is-contained': portalContainer, 'is-sized': desktopWidth && !portalContainer }" :style="desktopWidth ? { '--translation-picker-desktop-width': `${desktopWidth}px` } : undefined" @open-auto-focus="focusLanguageSearch" @close-auto-focus="emit('close-auto-focus', $event)">
        <header class="translation-picker-header">
          <DialogTitle>{{ t(field === 'source' ? 'chooseSourceLanguage' : 'chooseTargetLanguage') }}</DialogTitle>
          <DialogClose class="icon-button" :aria-label="t('closeLanguagePicker')"><X class="popup-icon" aria-hidden="true" /></DialogClose>
        </header>
        <DialogDescription class="translation-picker-description">{{ t('languageSearchHint') }}</DialogDescription>
        <ComboboxRoot
          :model-value="modelValue"
          :disabled="disabled"
          :open="true"
          :ignore-filter="true"
          :reset-model-value-on-clear="false"
          :reset-search-term-on-select="false"
          class="translation-combobox"
          @update:model-value="selectLanguage"
        >
          <div ref="searchElement" class="translation-search">
            <Search class="popup-icon" aria-hidden="true" />
            <ComboboxInput v-model="query" :display-value="() => ''" :placeholder="t('languageSearchPlaceholder')" :aria-label="t('languageSearchPlaceholder')" autocomplete="off" />
          </div>
          <ComboboxContent class="translation-picker-results" position="inline" @escape-key-down="emit('update:open', false)">
            <p v-if="!optionGroups.length" class="translation-empty" role="status">{{ t('languageSearchEmpty') }}</p>
            <ComboboxGroup v-for="group in optionGroups" :key="group.key">
              <ComboboxLabel v-if="group.labelKey" class="translation-group-label">{{ t(group.labelKey) }}</ComboboxLabel>
              <ComboboxItem v-for="option in group.options" :key="option.code" :value="option.code" :text-value="option.label" class="translation-language-option">
                <span class="translation-option-copy">
                  <span>{{ option.label }}</span>
                  <span v-if="option.code !== 'auto'" class="translation-option-detail">{{ option.english !== option.label ? option.english + ' · ' : '' }}{{ option.code }}</span>
                </span>
                <ComboboxItemIndicator><Check class="popup-icon" aria-hidden="true" /></ComboboxItemIndicator>
              </ComboboxItem>
            </ComboboxGroup>
          </ComboboxContent>
        </ComboboxRoot>
      </DialogContent>
    </DialogPortal>
  </DialogRoot>
</template>

<style>
.translation-picker, .translation-picker * { box-sizing: border-box; }
.translation-picker {
  color: var(--color-text);
  font-family: var(--font-family);
  font-size: var(--font-size-body);
  line-height: var(--line-height-body);
}
.translation-picker .popup-icon {
  flex: none;
  width: var(--icon-size);
  height: var(--icon-size);
  stroke-width: 1.75;
}
.translation-picker .icon-button {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: var(--control-height);
  min-height: var(--control-height);
  padding: var(--space-small);
  border: 1px solid transparent;
  border-radius: var(--radius-control);
  background: transparent;
  color: inherit;
  cursor: pointer;
}
.translation-picker .icon-button:active { background: var(--color-surface-hover); }
.translation-picker .icon-button:focus-visible { outline: 2px solid var(--color-focus); outline-offset: 3px; }
.translation-picker-header h2 {
  font-size: var(--font-size-title);
  font-weight: var(--font-weight-bold);
  line-height: var(--line-height-title);
  overflow-wrap: anywhere;
}
.translation-picker .translation-search input {
  width: 100%;
  min-width: 0;
  min-height: var(--control-height);
  padding: 10px var(--space-medium);
  border-radius: var(--radius-control);
  color: inherit;
  font: inherit;
}
@media (hover: hover) {
  .translation-picker .icon-button:hover { background: var(--color-surface-hover); }
}

/* 语言选择面板 */
.translation-picker-overlay {
  position: fixed;
  inset: 0;
  z-index: 30;
  background: #20212426;
}

.translation-picker-overlay.is-contained {
  position: absolute;
  z-index: 1;
  border-radius: var(--radius-card);
}

.translation-picker.is-contained {
  position: absolute;
  z-index: 2;
}

.translation-picker {
  position: fixed;
  inset: 12px;
  z-index: 31;
  display: flex;
  flex-direction: column;
  min-width: 0;
  padding: var(--space-large);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-card);
  background: var(--color-surface);
  box-shadow: 0 4px 20px #2021241a;
}

@media (min-width: 701px) {
  .translation-picker.is-sized {
    inset: 50% auto auto 50%;
    width: min(var(--translation-picker-desktop-width), calc(100vw - 24px));
    height: min(600px, calc(100dvh - 40px));
    max-height: calc(100dvh - 40px);
    transform: translate(-50%, -50%);
  }
}

.translation-picker-header {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-small);
}

.translation-picker-header h2 {
  margin: 0;
}

.translation-picker-description {
  color: var(--color-text-secondary);
  font-size: var(--font-size-small);
  line-height: var(--line-height-small);
  flex: none;
  margin: 0 0 var(--space-medium);
}

.translation-combobox {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-height: 0;
}

.translation-search {
  display: flex;
  flex: none;
  align-items: center;
  gap: var(--space-small);
  padding-left: var(--space-medium);
  border: 1px solid var(--color-input-border);
  border-radius: var(--radius-control);
  margin-bottom: var(--space-small);
}

.translation-search:focus-within {
  border-color: var(--color-focus);
  box-shadow: 0 0 0 1px var(--color-focus);
}

.translation-search input {
  border: 0;
  background: transparent;
  font-size: var(--font-size-body);
  line-height: var(--line-height-body);
}

.translation-search input:focus-visible {
  outline: none;
}

.translation-picker-results {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior-y: contain;
}

.translation-group-label {
  display: block;
  position: sticky;
  top: 0;
  z-index: 1;
  padding: 8px;
  background: var(--color-surface);
  color: var(--color-text-secondary);
  font-size: var(--font-size-small);
  line-height: var(--line-height-small);
}

.translation-language-option {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-small);
  min-height: var(--control-height);
  padding: 8px;
  border-radius: 6px;
  font-size: var(--font-size-body);
  line-height: var(--line-height-body);
  cursor: pointer;
  user-select: none;
}

.translation-language-option[data-highlighted],
.translation-language-option[data-state='checked'] {
  background: var(--color-surface-hover);
  outline: none;
}

.translation-option-copy {
  flex: 1;
  min-width: 0;
  overflow-wrap: anywhere;
}

.translation-option-copy > span {
  display: block;
}

.translation-option-detail {
  color: var(--color-text-secondary);
  font-size: var(--font-size-small);
  line-height: var(--line-height-small);
}

.translation-empty {
  padding: var(--space-medium);
  color: var(--color-text-secondary);
  font-size: var(--font-size-small);
  line-height: var(--line-height-small);
}

</style>
