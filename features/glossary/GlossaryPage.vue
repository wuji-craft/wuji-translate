<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { Plus, Search, ChevronDown, ChevronLeft, ChevronRight, Check, Ellipsis, Pencil, Trash, Globe, Lock } from '@lucide/vue';
import { SelectRoot, SelectTrigger, SelectValue, SelectIcon, SelectPortal, SelectContent, SelectViewport, SelectItem, SelectItemText, SelectItemIndicator, DropdownMenuRoot, DropdownMenuTrigger, DropdownMenuPortal, DropdownMenuContent, DropdownMenuItem, SwitchRoot, SwitchThumb, TooltipProvider, TooltipRoot, TooltipTrigger, TooltipPortal, TooltipContent } from 'reka-ui';
import { isTranslationLanguage, translationLanguageKey, type SourceLanguageCode, type TranslationLanguageCode } from '../../shared/languages';
import { useGlossaryPage } from './useGlossaryPage';
import GlossaryDialogs from './GlossaryDialogs.vue';
import TranslationLanguagePicker from '../../utils/TranslationLanguagePicker.vue';
import './glossary.css';

const { t } = useI18n();
const m = useGlossaryPage(t);
const emit = defineEmits<{ 'detail-change': [value: boolean] }>();
watch(() => Boolean(m.active), value => emit('detail-change', value), { immediate: true });
defineExpose({ createLibrary: () => m.editLibrary(), canCreateLibrary: computed(() => !m.loading && !m.loadError && !m.busy) });
const languagePickerOpen = ref(false);
const languagePickerHost = ref<HTMLElement>();
const languageTrigger = ref<HTMLButtonElement>();
const recentLanguages = ref<TranslationLanguageCode[]>([]);
const lockTooltipId = ref<string | null>(null);
watch(() => [m.active?.id, m.page, m.query, m.language], () => { lockTooltipId.value = null; });
function selectLanguage(value: SourceLanguageCode) {
  if (!isTranslationLanguage(value)) return;
  m.language = value;
  recentLanguages.value = [value, ...recentLanguages.value.filter(code => code !== value)].slice(0, 5);
  languagePickerOpen.value = false;
}
function restoreLanguageFocus(event: Event) { event.preventDefault(); languageTrigger.value?.focus(); }
const filters = computed(() => [
  { id: 'status', label: t('glStatus'), value: m.status, visible: !m.active, options: ['all', 'enabled', 'disabled'].map(value => ({ value, label: t({ all: 'glAllStatuses', enabled: 'glEnabled', disabled: 'glDisabled' }[value]!) })) },
]);
function changeFilter(id: string, value: unknown) { if (typeof value !== 'string') return; if (id === 'status') m.status = value; else m.language = value; }
function scope(domains: string[]) { return domains.includes('*') ? t('glAllSites') : domains.join(' · '); }
</script>

<template>
  <TooltipProvider :delay-duration="250">
  <div class="glossary-feature">
    <div v-if="m.active" class="gl-breadcrumb" role="navigation" :aria-label="t('glBreadcrumb')">
      <button class="gl-text-button" @click="m.open(null)">{{ t('optionsGlossaryTitle') }}</button><ChevronRight aria-hidden="true" /><span aria-current="page">{{ m.name(m.active) }}</span>
    </div>
    <div v-if="m.active" class="gl-heading">
      <div class="gl-detail-title"><h2>{{ m.name(m.active) }}</h2><span class="gl-status-badge" :class="m.active.enabled ? 'is-enabled' : 'is-disabled'">{{ m.active.enabled ? t('glEnabled') : t('glDisabled') }}</span></div>
      <div v-if="!m.active.readonly" class="gl-actions"><button class="gl-button" @click="m.editLibrary(m.active)"><Pencil aria-hidden="true" />{{ t('glEditLibrary') }}</button><button class="gl-button gl-primary" :disabled="m.termLimitReached" @click="m.editTerm()"><Plus aria-hidden="true" />{{ t('glAddTerm') }}</button></div>
      <div class="gl-detail-meta"><template v-if="m.description(m.active)"><span>{{ m.description(m.active) }}</span><span class="gl-meta-separator" aria-hidden="true">·</span></template><span class="gl-detail-sites"><Globe aria-hidden="true" /><span>{{ scope(m.active.domains) }}</span></span></div>
    </div>
    <p v-if="m.active && !m.active.readonly && m.termLimitReached" class="gl-limit-notice">{{ t('glTermLimitReached') }}</p>
    <div v-if="m.loading" class="gl-panel gl-empty" role="status">{{ t('glLoading') }}</div>
    <div v-else-if="m.loadError" class="gl-panel gl-empty">
      <p role="alert">{{ m.loadError }}</p>
      <button type="button" class="gl-button" @click="m.load()">{{ t('retry') }}</button>
    </div>
    <section v-else class="gl-panel" :aria-label="m.active ? t('glTerms') : t('optionsGlossarySection')">
      <div class="gl-toolbar">
        <label class="gl-search"><Search aria-hidden="true" /><input v-model="m.query" :aria-label="t(m.active ? 'glSearchTerms' : 'glSearchLibraries')" :placeholder="t(m.active ? 'glSearchTerms' : 'glSearchLibraries')" /></label>
        <span v-if="!m.active" class="gl-count">{{ m.list.length }} {{ t('glLibraryUnit') }}</span>
        <template v-for="filter in filters" :key="filter.id">
          <SelectRoot v-if="filter.visible" :model-value="filter.value" @update:model-value="changeFilter(filter.id, $event)">
            <SelectTrigger class="gl-select" :aria-label="filter.label"><SelectValue /><SelectIcon><ChevronDown aria-hidden="true" /></SelectIcon></SelectTrigger>
            <SelectPortal><SelectContent class="gl-select-content" position="popper" :side-offset="6" :collision-padding="12"><SelectViewport class="gl-select-viewport"><SelectItem v-for="option in filter.options" :key="option.value" :value="option.value" class="gl-select-item"><SelectItemText>{{ option.label }}</SelectItemText><SelectItemIndicator><Check aria-hidden="true" /></SelectItemIndicator></SelectItem></SelectViewport></SelectContent></SelectPortal>
          </SelectRoot>
        </template>
        <div v-if="m.active" class="gl-language-filter"><button ref="languageTrigger" type="button" class="gl-select" aria-haspopup="dialog" :aria-expanded="languagePickerOpen" :aria-label="t('glTargetLanguage')" @click="languagePickerOpen = true"><span>{{ m.language === 'all' ? t('glAllLanguages') : t(translationLanguageKey(m.language as TranslationLanguageCode)) }}</span><ChevronDown aria-hidden="true" /></button><button v-if="m.language !== 'all'" class="gl-text-button" @click="m.language = 'all'">{{ t('glAllLanguages') }}</button></div>
      </div>
      <template v-if="!m.active">
        <div class="gl-library-labels"><span>{{ t('glLibraryName') }}</span><span>{{ t('glSites') }}</span><span>{{ t('glEnabled') }}</span><span>{{ t('glActions') }}</span></div>
        <article v-for="library in m.list" :key="library.id" class="gl-library-row">
          <button class="gl-library-link" @click="m.open(library.id)"><span class="gl-name-line"><strong>{{ m.name(library) }}</strong><span class="gl-badge" :aria-label="`${library.termCount} ${t('glTermUnit')}`">{{ library.termCount }}</span></span><span v-if="m.description(library)" class="gl-library-description">{{ m.description(library) }}</span></button>
          <span class="gl-scope" :title="scope(library.domains)">{{ scope(library.domains) }}</span>
          <SwitchRoot :model-value="library.enabled" :disabled="m.busy" class="gl-switch" @update:model-value="m.setEnabled(library, $event)" :aria-label="`${m.name(library)} · ${t('glEnableLibrary')}`"><SwitchThumb class="gl-switch-thumb" /></SwitchRoot>
          <span v-if="library.readonly" class="gl-built-in">{{ t('glBuiltIn') }}</span>
          <DropdownMenuRoot v-else><DropdownMenuTrigger class="gl-icon-button" :aria-label="`${m.name(library)} · ${t('glActions')}`"><Ellipsis aria-hidden="true" /></DropdownMenuTrigger><DropdownMenuPortal><DropdownMenuContent class="gl-menu" align="end" :side-offset="4"><DropdownMenuItem class="gl-menu-item" @select="m.editLibrary(library)">{{ t('glEditLibrary') }}</DropdownMenuItem><DropdownMenuItem class="gl-menu-item gl-danger-text" @select="m.requestDelete(library)">{{ t('glDeleteLibrary') }}</DropdownMenuItem></DropdownMenuContent></DropdownMenuPortal></DropdownMenuRoot>
        </article>
        <div v-if="!m.list.length" class="gl-empty">{{ t('glNoLibraries') }}</div>
      </template>
      <template v-else>
        <table v-if="m.visibleTerms.length" class="gl-term-table" :class="{ 'gl-readonly-table': m.active.readonly }"><thead><tr><th class="gl-number">{{ t('glNumber') }}</th><th>{{ t('glTerm') }}</th><th>{{ t('glTranslation') }}</th><th>{{ t('glTargetLanguage') }}</th><th class="gl-term-actions">{{ t('glActions') }}</th></tr></thead><tbody><tr v-for="(term, index) in m.visibleTerms" :key="term.id"><td class="gl-number">{{ (m.page - 1) * Number(m.pageSize) + index + 1 }}</td><td class="gl-term-source"><span v-if="m.active.readonly">{{ term.source }}</span><button v-else class="gl-text-button" @click="m.editTerm(term)">{{ term.source }}</button></td><td class="gl-term-target">{{ term.target }}</td><td class="gl-term-language"><span class="gl-badge">{{ t(translationLanguageKey(term.targetLanguage)) }}</span></td><td class="gl-term-actions"><TooltipRoot v-if="m.active.readonly" :open="lockTooltipId === term.id" :disable-closing-trigger="true" @update:open="lockTooltipId = $event ? term.id : lockTooltipId === term.id ? null : lockTooltipId"><TooltipTrigger as-child><button type="button" class="gl-lock-hint" :aria-label="t('glBuiltInTermLocked')" @click="lockTooltipId = lockTooltipId === term.id ? null : term.id"><Lock aria-hidden="true" /></button></TooltipTrigger><TooltipPortal><TooltipContent class="gl-lock-tooltip" :side-offset="6" :collision-padding="12">{{ t('glBuiltInTermLocked') }}</TooltipContent></TooltipPortal></TooltipRoot><template v-else><button class="gl-icon-button" :aria-label="`${t('glEditTerm')} · ${term.source}`" @click="m.editTerm(term)"><Pencil aria-hidden="true" /></button><button class="gl-icon-button" :aria-label="`${t('glDeleteTerm')} · ${term.source}`" @click="m.requestDelete(m.active, term)"><Trash aria-hidden="true" /></button></template></td></tr></tbody></table>
        <div v-else class="gl-empty">{{ t('glNoTerms') }}</div>
        <div class="gl-pagination"><span>{{ t('glTotal') }} {{ m.terms.length }} {{ t('glTermUnit') }}</span><label class="gl-page-size"><span>{{ t('glPerPage') }}</span><SelectRoot v-model="m.pageSize"><SelectTrigger class="gl-select" :aria-label="t('glPerPage')"><SelectValue /><SelectIcon><ChevronDown aria-hidden="true" /></SelectIcon></SelectTrigger><SelectPortal><SelectContent class="gl-select-content" position="popper" :side-offset="6"><SelectViewport class="gl-select-viewport"><SelectItem v-for="size in ['20', '50']" :key="size" :value="size" class="gl-select-item"><SelectItemText>{{ size }}</SelectItemText><SelectItemIndicator><Check aria-hidden="true" /></SelectItemIndicator></SelectItem></SelectViewport></SelectContent></SelectPortal></SelectRoot><span>{{ t('glPageUnit') }}</span></label><div class="gl-pages"><button class="gl-icon-button" :disabled="m.page === 1" :aria-label="t('glPrevious')" @click="m.page--"><ChevronLeft aria-hidden="true" /></button><span>{{ m.page }} / {{ m.pages }}</span><button class="gl-icon-button" :disabled="m.page === m.pages" :aria-label="t('glNext')" @click="m.page++"><ChevronRight aria-hidden="true" /></button></div></div>
      </template>
    </section>
    <Teleport to="body"><div ref="languagePickerHost" class="gl-picker-host" /></Teleport>
    <TranslationLanguagePicker v-if="languagePickerHost" v-model:open="languagePickerOpen" field="target" :model-value="isTranslationLanguage(m.language) ? m.language : undefined" :recent="recentLanguages" :disabled="false" :portal-container="languagePickerHost" @select="selectLanguage" @close-auto-focus="restoreLanguageFocus" />
    <GlossaryDialogs :model="m" />
  </div>
  </TooltipProvider>
</template>
