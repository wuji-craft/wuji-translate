<script setup lang="ts">
import { ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { Check, ChevronDown, X } from '@lucide/vue';
import { DialogRoot, DialogPortal, DialogOverlay, DialogContent, DialogTitle, DialogDescription, DialogClose, RadioGroupRoot, RadioGroupItem, RadioGroupIndicator, CheckboxRoot, CheckboxIndicator } from 'reka-ui';
import { isTranslationLanguage, translationLanguageKey, type SourceLanguageCode, type TranslationLanguageCode } from '../../shared/languages';
import type { GlossaryPageModel } from './useGlossaryPage';
const props = defineProps<{ model: GlossaryPageModel }>();
import TranslationLanguagePicker from '../../utils/TranslationLanguagePicker.vue';
const { t } = useI18n();
const languagePickerOpen = ref(false);
const languagePickerHost = ref<HTMLElement>();
const languageTrigger = ref<HTMLButtonElement>();
const recentLanguages = ref<TranslationLanguageCode[]>([]);
watch(() => props.model.editor.kind, () => { languagePickerOpen.value = false; });
function selectLanguage(value: SourceLanguageCode) {
  if (!isTranslationLanguage(value)) return;
  props.model.editor.language = value;
  recentLanguages.value = [value, ...recentLanguages.value.filter(code => code !== value)].slice(0, 5);
  languagePickerOpen.value = false;
}
function restoreLanguageFocus(event: Event) { event.preventDefault(); languageTrigger.value?.focus(); }

</script>
<template>
  <Teleport to="body"><div ref="languagePickerHost" class="gl-picker-host" /></Teleport>
  <DialogRoot :open="Boolean(model.editor.kind)" @update:open="!$event && !model.busy && (model.editor.kind = null)"><DialogPortal><DialogOverlay class="gl-overlay" /><DialogContent class="gl-dialog" :aria-describedby="undefined"><form :aria-busy="model.busy" @submit.prevent="model.save()">
    <header class="gl-dialog-heading"><DialogTitle as="h2">{{ t(model.editor.kind === 'library' ? model.editor.id ? 'glEditLibrary' : 'glNewLibrary' : model.editor.id ? 'glEditTerm' : 'glAddTerm') }}</DialogTitle><DialogClose :disabled="model.busy" class="gl-icon-button" :aria-label="t('glClose')"><X aria-hidden="true" /></DialogClose></header>
    <div class="gl-dialog-body" :inert="model.busy">
      <template v-if="model.editor.kind === 'library'">
        <div class="gl-field">
          <label for="gl-library-name">{{ t('glName') }}</label>
          <input id="gl-library-name" v-model="model.editor.name" maxlength="40" :placeholder="t('glNamePlaceholder')" aria-describedby="gl-library-name-hint" />
          <p id="gl-library-name-hint" class="gl-hint">{{ t('glNameHint') }}</p>
        </div>
        <label class="gl-field"><span>{{ t('glDescription') }} <span class="gl-optional">{{ t('glOptional') }}</span></span><textarea v-model="model.editor.description" rows="2" :placeholder="t('glDescriptionPlaceholder')" /></label>
        <div class="gl-field"><span id="gl-scope-label">{{ t('glScope') }}</span><RadioGroupRoot v-model="model.editor.scope" aria-labelledby="gl-scope-label" class="gl-radio-group"><label class="gl-radio-label"><RadioGroupItem value="all" class="gl-radio"><RadioGroupIndicator class="gl-radio-indicator" /></RadioGroupItem>{{ t('glAllSites') }}</label><label class="gl-radio-label"><RadioGroupItem value="specified" class="gl-radio" aria-controls="gl-domains"><RadioGroupIndicator class="gl-radio-indicator" /></RadioGroupItem>{{ t('glSpecifiedSites') }}</label></RadioGroupRoot>
          <div v-show="model.editor.scope === 'specified'"><textarea id="gl-domains" v-model="model.editor.domains" rows="4" :disabled="model.editor.scope !== 'specified'" :aria-label="t('glSites')" :placeholder="t('glDomainsPlaceholder')" aria-describedby="gl-domain-hint" spellcheck="false" autocapitalize="none" /><p id="gl-domain-hint" class="gl-hint">{{ t('glDomainHint') }}</p></div>
        </div>
        <label class="gl-enabled-field"><span>{{ t('glEnableLibrary') }}</span><CheckboxRoot v-model="model.editor.enabled" class="gl-checkbox"><CheckboxIndicator><Check aria-hidden="true" /></CheckboxIndicator></CheckboxRoot></label>
      </template>
      <template v-else>
        <label class="gl-field"><span>{{ t('glTerm') }}</span><input v-model="model.editor.source" maxlength="200" :placeholder="t('glTermPlaceholder')" spellcheck="false" autocapitalize="none" /></label>
        <label class="gl-field"><span>{{ t('glTranslation') }}</span><input v-model="model.editor.target" maxlength="500" :placeholder="t('glTranslationPlaceholder')" /></label>
        <div class="gl-field"><span id="gl-language-label">{{ t('glTargetLanguage') }}</span><button ref="languageTrigger" type="button" class="gl-select gl-full" aria-labelledby="gl-language-label" aria-haspopup="dialog" :aria-expanded="languagePickerOpen" @click="languagePickerOpen = true"><span>{{ t(translationLanguageKey(model.editor.language as TranslationLanguageCode)) }}</span><ChevronDown aria-hidden="true" /></button><p class="gl-hint">{{ t('glLanguageHint') }}</p></div>
      </template>
      <p v-if="model.editor.error" class="gl-error" role="alert">{{ model.editor.error }}</p>
    </div>
    <footer class="gl-dialog-footer"><DialogClose :disabled="model.busy" class="gl-button">{{ t('glCancel') }}</DialogClose><button class="gl-button gl-primary" type="submit" :disabled="model.busy">{{ t(model.busy ? 'glSaving' : 'glSave') }}</button></footer>
  </form><TranslationLanguagePicker v-if="languagePickerHost" v-model:open="languagePickerOpen" field="target" :model-value="isTranslationLanguage(model.editor.language) ? model.editor.language : undefined" :recent="recentLanguages" :disabled="false" :portal-container="languagePickerHost" @select="selectLanguage" @close-auto-focus="restoreLanguageFocus" /></DialogContent></DialogPortal></DialogRoot>
  <DialogRoot :open="Boolean(model.pending)" @update:open="!$event && !model.busy && (model.pending = null)"><DialogPortal><DialogOverlay class="gl-overlay" /><DialogContent class="gl-dialog gl-confirm"><header class="gl-dialog-heading"><DialogTitle as="h2">{{ t('glConfirmDelete') }}</DialogTitle></header><DialogDescription class="gl-confirm-copy">{{ t(model.pending?.kind === 'term' ? 'glDeleteTermQuestion' : 'glDeleteLibraryQuestion') }}「{{ model.pending?.name }}」{{ t('glQuestionEnd') }}<span v-if="model.pending?.kind === 'library'"> {{ t('glDeleteLibraryWarning') }}</span></DialogDescription><p v-if="model.deleteError" class="gl-error gl-dialog-body" role="alert">{{ model.deleteError }}</p><footer class="gl-dialog-footer"><DialogClose :disabled="model.busy" class="gl-button">{{ t('glCancel') }}</DialogClose><button class="gl-button gl-danger" :disabled="model.busy" @click="model.remove()">{{ t('glConfirmDelete') }}</button></footer></DialogContent></DialogPortal></DialogRoot>
</template>
