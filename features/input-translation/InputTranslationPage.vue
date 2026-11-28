<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue';
import { browser } from 'wxt/browser';
import { ArrowRight, ChevronDown, Space } from '@lucide/vue';
import { SwitchRoot, SwitchThumb } from 'reka-ui';
import InputTranslationFeedback from './InputTranslationFeedback.vue';
import { useI18n } from 'vue-i18n';
import TranslationLanguagePicker from '@/utils/TranslationLanguagePicker.vue';
import { showToast } from '@/utils/toast';
import { getInputTranslationSettings, saveInputTranslationEnabled, saveInputTranslationLanguage } from '@/services/input-translation-settings';
import { isTranslationLanguage, translationLanguageKey, type SourceLanguageCode } from '@/shared/languages';
import { formatInputTranslationTrigger, inputTranslationLimit, inputTranslationPort, type InputTranslationEvent, type InputTranslationSettings } from '@/shared/input-translation';
import type { TranslationLanguageField } from '@/shared/settings.types';

const emit = defineEmits<{ 'edit-shortcut': [] }>();
const { t } = useI18n();
const settings = ref<InputTranslationSettings>({ enabled: true, source: 'auto', target: 'en', recentSource: [], recentTarget: [], trigger: { type: 'triple-space' } });
const loaded = ref(false);
const isMac = ref(false);
const saving = ref(false);
const loadError = ref(false);
const text = ref(t('inputTranslationExample'));
const editor = ref<HTMLInputElement>();
const sourceButton = ref<HTMLButtonElement>();
const targetButton = ref<HTMLButtonElement>();
const pickerOpen = ref(false);
const pickerWidth = ref<number>();
const pickerField = ref<TranslationLanguageField>('source');
const pending = ref(false);
const feedback = ref<'success' | 'error' | 'too-long'>();
const feedbackId = ref(0);
const undo = ref<{ original: string; translation: string; target: InputTranslationSettings['target'] }>();
let port: ReturnType<typeof browser.runtime.connect> | undefined;
let disposed = false;
let generation = 0;
let loadGeneration = 0;
let feedbackTimer: ReturnType<typeof setTimeout> | undefined;
let requestTimer: ReturnType<typeof setTimeout> | undefined;
let spaces = 0;
let lastSpace = 0;
let nextCaret = -1;
const controlsDisabled = computed(() => !loaded.value || saving.value || loadError.value);
const inputDisabled = computed(() => controlsDisabled.value || !settings.value.enabled);
const triggerLabel = computed(() => {
  const trigger = settings.value.trigger;
  if (trigger.type === 'triple-space') return t('inputTranslationTripleSpace');
  return formatInputTranslationTrigger(trigger, isMac.value, t('inputTranslationSpace'));
});
const trialHint = computed(() => settings.value.trigger.type === 'triple-space'
  ? t('inputTranslationTrialHint') : t('inputTranslationCombinationHint', { shortcut: triggerLabel.value }));

function resetSpaces() { spaces = 0; nextCaret = -1; }
function hideFeedback() { clearTimeout(feedbackTimer); feedback.value = undefined; undo.value = undefined; }
function showFeedback(kind: 'success' | 'error' | 'too-long') {
  clearTimeout(feedbackTimer);
  if (kind !== 'success') undo.value = undefined;
  feedbackId.value++;
  feedback.value = kind;
  feedbackTimer = setTimeout(hideFeedback, 3000);
}
function placeCaretAtEnd(value: string) {
  void nextTick(() => {
    if (!disposed && text.value === value && document.activeElement === editor.value) editor.value?.setSelectionRange(value.length, value.length);
  });
}
function cancelTranslation() {
  generation++;
  clearTimeout(requestTimer);
  const previous = port;
  port = undefined;
  pending.value = false;
  previous?.disconnect();
}
function invalidate() { cancelTranslation(); hideFeedback(); resetSpaces(); }
function handleInput() { cancelTranslation(); hideFeedback(); }
async function load() {
  const id = ++loadGeneration;
  try {
    const result = await getInputTranslationSettings();
    if (disposed || id !== loadGeneration) return;
    invalidate();
    settings.value = result;
    loaded.value = true;
    loadError.value = false;
  } catch {
    if (!disposed && id === loadGeneration) loadError.value = true;
  }
}
async function save(action: () => Promise<void>) {
  if (controlsDisabled.value) return;
  saving.value = true;
  invalidate();
  try { await action(); }
  catch {
    if (!disposed) showToast(t('inputTranslationSaveFailed'));
    saving.value = false;
    return;
  }
  await load();
  saving.value = false;
}
function selectLanguage(value: SourceLanguageCode) {
  const field = pickerField.value;
  if (field === 'target' && !isTranslationLanguage(value)) return;
  pickerOpen.value = false;
  void save(() => saveInputTranslationLanguage(field, value));
}
function updatePickerWidth() {
  pickerWidth.value = (pickerField.value === 'source' ? sourceButton.value : targetButton.value)?.getBoundingClientRect().width;
}
function openPicker(field: TranslationLanguageField) { pickerField.value = field; updatePickerWidth(); pickerOpen.value = true; }
function restorePickerFocus(event: Event) {
  event.preventDefault();
  void nextTick(() => (pickerField.value === 'source' ? sourceButton.value : targetButton.value)?.focus());
}
function translate(source = text.value) {
  if (inputDisabled.value || pending.value || !source.trim()) return;
  if (source.length > inputTranslationLimit) { showFeedback('too-long'); return; }
  hideFeedback();
  const snapshot = text.value;
  const original = source;
  const target = settings.value.target;
  const id = ++generation;
  pending.value = true;
  function finish(translation?: string, tooLong = false) {
    if (disposed || id !== generation || text.value !== snapshot) return;
    cancelTranslation();
    if (!translation?.trim()) {
      text.value = original;
      showFeedback(tooLong ? 'too-long' : 'error');
      return;
    }
    text.value = translation;
    undo.value = { original, translation, target };
    showFeedback('success');
    placeCaretAtEnd(translation);
  }
  try {
    const connection = browser.runtime.connect({ name: inputTranslationPort });
    port = connection;
    connection.onMessage.addListener((event: InputTranslationEvent) => {
      if (port !== connection) return;
      finish(event?.ok && typeof event.translation === 'string' ? event.translation : undefined, event?.ok === false && event.error === 'too-long');
    });
    connection.onDisconnect.addListener(() => { if (port === connection) finish(); });
    requestTimer = setTimeout(() => finish(), 65_000);
    connection.postMessage({ text: original, source: settings.value.source, target });
  } catch { finish(); }
}
function handleKeydown(event: KeyboardEvent) {
  if (inputDisabled.value || event.isComposing || event.keyCode === 229 || event.repeat) { resetSpaces(); return; }
  const trigger = settings.value.trigger;
  if (trigger.type === 'combination') {
    if (event.code === trigger.code && event.ctrlKey === trigger.ctrl && event.altKey === trigger.alt
      && event.shiftKey === trigger.shift && event.metaKey === trigger.meta) { event.preventDefault(); translate(); }
    return;
  }
  if (event.key !== ' ' || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey || pending.value) { resetSpaces(); return; }
  const input = event.currentTarget as HTMLInputElement;
  const caret = input.selectionStart ?? 0;
  const now = Date.now();
  spaces = now - lastSpace < 600 && caret === nextCaret ? spaces + 1 : 1;
  lastSpace = now;
  nextCaret = caret + 1;
  if (spaces !== 3) return;
  resetSpaces();
  event.preventDefault();
  // 完成后再清理空格
  const source = caret === input.selectionEnd && input.value.slice(caret - 2, caret) === '  '
    ? input.value.slice(0, caret - 2) + input.value.slice(caret)
    : input.value;
  translate(source);
}
function undoTranslation() {
  if (!undo.value || text.value !== undo.value.translation) { hideFeedback(); return; }
  text.value = undo.value.original;
  hideFeedback();
  void nextTick(() => editor.value?.focus());
}
function storageChanged(changes: Record<string, unknown>, area: string) {
  if (area === 'local' && Object.keys(changes).some(key => key.startsWith('inputTranslation:'))) void load();
}
onMounted(() => { void browser.runtime.getPlatformInfo().then(platform => { isMac.value = platform.os === 'mac'; }).catch(() => undefined); browser.storage.onChanged.addListener(storageChanged); window.addEventListener('resize', updatePickerWidth); void load(); });
onBeforeUnmount(() => {
  disposed = true;
  loadGeneration++;
  invalidate();
  browser.storage.onChanged.removeListener(storageChanged);
  window.removeEventListener('resize', updatePickerWidth);
});
</script>

<template>
  <div class="input-translation-page">
    <p v-if="loadError" class="it-error" role="alert">{{ t('inputTranslationLoadFailed') }} <button class="it-link" @click="load()">{{ t('inputTranslationRetry') }}</button></p>
    <section class="it-card" :aria-busy="!loaded || saving" :aria-label="t('optionsInputSection')">
      <div class="it-enabled-row">
        <span id="it-enabled-label" class="it-label">{{ t('inputTranslationEnable') }}</span>
        <SwitchRoot :model-value="settings.enabled" :disabled="controlsDisabled" class="it-switch" aria-labelledby="it-enabled-label" @update:model-value="save(() => saveInputTranslationEnabled($event))"><SwitchThumb class="it-switch-thumb" /></SwitchRoot>
      </div>
      <div class="it-preferences">
        <div class="it-languages">
          <div><span id="it-source-label" class="it-field-label">{{ t('inputTranslationSource') }}</span><button ref="sourceButton" class="it-select" :disabled="inputDisabled" aria-haspopup="dialog" :aria-expanded="pickerOpen && pickerField === 'source'" aria-labelledby="it-source-label it-source-value" @click="openPicker('source')"><span id="it-source-value">{{ t(translationLanguageKey(settings.source)) }}</span><ChevronDown aria-hidden="true" /></button></div>
          <ArrowRight class="it-arrow" aria-hidden="true" />
          <div><span id="it-target-label" class="it-field-label">{{ t('inputTranslationTarget') }}</span><button ref="targetButton" class="it-select" :disabled="inputDisabled" aria-haspopup="dialog" :aria-expanded="pickerOpen && pickerField === 'target'" aria-labelledby="it-target-label it-target-value" @click="openPicker('target')"><span id="it-target-value">{{ t(translationLanguageKey(settings.target)) }}</span><ChevronDown aria-hidden="true" /></button></div>
        </div>
        <div class="it-trigger"><span class="it-label">{{ t('inputTranslationTrigger') }}</span><div class="it-trigger-value"><span>{{ triggerLabel }}</span><kbd v-if="settings.trigger.type === 'triple-space'" :aria-label="t('inputTranslationSpace')"><Space aria-hidden="true" /></kbd><a class="it-link" href="#shortcuts" @click.prevent="emit('edit-shortcut')">{{ t('inputTranslationModify') }}</a></div></div>
      </div>
    </section>
    <section class="it-card" aria-labelledby="it-trial-title">
      <header class="it-card-heading"><h2 id="it-trial-title">{{ t('inputTranslationTry') }}</h2></header>
      <div class="it-trial"><p id="it-trial-hint">{{ trialHint }}</p><div class="it-editor"><input ref="editor" v-model="text" type="text" class="it-trial-input" :disabled="inputDisabled" :aria-busy="pending" :aria-label="t('inputTranslationTrialInput')" aria-describedby="it-trial-hint" spellcheck="false" autocomplete="off" @input="handleInput()" @keydown="handleKeydown" @compositionstart="resetSpaces()" @pointerdown="resetSpaces()" @blur="resetSpaces()" /></div></div>
    </section>
    <TranslationLanguagePicker v-model:open="pickerOpen" :desktop-width="pickerWidth" :field="pickerField" :model-value="settings[pickerField]" :recent="pickerField === 'source' ? settings.recentSource : settings.recentTarget" :disabled="inputDisabled" @select="selectLanguage" @close-auto-focus="restorePickerFocus" />
    <InputTranslationFeedback :anchor="editor" :pending="pending" :open="!!feedback" :feedback-id="feedbackId" :message="feedback === 'success' && undo ? t('inputTranslationReplaced', { language: t(translationLanguageKey(undo.target)) }) : t(feedback === 'too-long' ? 'inputTranslationTooLong' : 'inputTranslationFailed')" :can-undo="feedback === 'success' && !!undo" @undo="undoTranslation()" @dismiss="hideFeedback()" />
  </div>
</template>

<style scoped>
.input-translation-page { color: var(--color-text); font-size: var(--font-size-body); line-height: var(--line-height-body); }
.it-card { margin-bottom: 22px; border: 1px solid var(--color-border); border-radius: 14px; background: var(--color-surface); }
.it-enabled-row { display: flex; justify-content: space-between; align-items: center; gap: 24px; min-height: 88px; padding: 24px 26px; }
.it-label { font-size: 14px; font-weight: 550; }
.it-switch { display: flex; align-items: center; flex: none; width: 38px; height: 44px; padding: 0; border: 0; background: transparent; position: relative; }
.it-switch::before { content: ''; position: absolute; inset: 10px 0 11px; border-radius: 20px; background: #c7c9cc; }
.it-switch[data-state=checked]::before { background: var(--color-text); }
.it-switch-thumb { position: relative; width: 17px; height: 17px; margin-left: 3px; border-radius: 50%; background: #fff; transition: transform .15s; }
.it-switch-thumb[data-state=checked] { transform: translateX(15px); }
.it-preferences { padding: 0 26px 26px; }
.it-languages { display: grid; grid-template-columns: minmax(0,1fr) 26px minmax(0,1fr); gap: 16px; align-items: end; border-top: 1px solid var(--color-border); padding-top: 24px; }
.it-field-label { display: block; margin-bottom: 10px; font-size: var(--font-size-form); line-height: var(--line-height-form); }
.it-select { display: flex; align-items: center; justify-content: space-between; gap: 12px; width: 100%; min-height: var(--control-height); padding: 10px 12px; border: 1px solid var(--color-border); border-radius: var(--radius-control); font-size: var(--font-size-form); line-height: var(--line-height-form); text-align: start; background: var(--color-surface); }
.it-select > span { min-width: 0; overflow-wrap: anywhere; }
.it-select svg { width: 16px; height: 16px; }
.it-arrow { align-self: end; width: 20px; height: 44px; color: #92969b; justify-self: center; }
.it-trigger { display: flex; align-items: center; justify-content: space-between; gap: 14px; margin-top: 25px; padding-top: 24px; border-top: 1px solid var(--color-border); }
.it-trigger-value { display: flex; align-items: center; justify-content: flex-end; flex-wrap: wrap; gap: 12px; min-width: 0; font-size: 13px; color: var(--color-text-secondary); }
.it-trigger-value > span { overflow-wrap: anywhere; }
.it-trigger kbd { display: inline-flex; align-items: center; justify-content: center; width: 52px; height: 32px; padding: 4px 12px; border: 1px solid #dfe1e3; border-bottom-width: 2px; border-radius: 5px; background: #f8f8f7; }
.it-trigger kbd svg { width: 23px; height: 20px; }
.it-link { display: inline-flex; align-items: center; min-height: 44px; padding: 0 4px; font-size: 13px; color: var(--color-text-secondary); flex: none; }
.it-link:hover { text-decoration: underline; text-underline-offset: 4px; }
.it-card-heading { padding: 22px 26px; border-bottom: 1px solid var(--color-border); }
.it-card-heading h2 { margin: 0; font-size: 15px; font-weight: 550; }
.it-trial { padding: 24px 26px; }
.it-trial p { margin: 0 0 14px; color: var(--color-text-secondary); font-size: 13px; line-height: 1.8; overflow-wrap: anywhere; }
.it-trial-input { display: block; width: 100%; height: var(--control-height); padding: 10px 12px; border: 1px solid var(--color-input-border); border-radius: var(--radius-control); font: var(--font-size-form)/var(--line-height-form) var(--font-family); color: var(--color-text); background: var(--color-surface); }
.it-select:focus-visible,.it-trial-input:focus-visible { outline: none; border-color: var(--color-focus); box-shadow: 0 0 0 1px var(--color-focus); }
button:disabled,input:disabled { opacity: .45; cursor: default; }
.it-error { color: var(--color-danger); font-size: 13px; }
@media(max-width:700px) { .it-enabled-row,.it-card-heading,.it-trial { padding: 20px; } .it-preferences { padding: 0 20px 22px; } .it-languages { grid-template-columns: minmax(0,1fr); gap: 10px; } .it-arrow { height: 20px; transform: rotate(90deg); } .it-trigger { align-items: flex-start; flex-direction: column; gap: 12px; } .it-trigger-value { justify-content: flex-start; gap: 10px; } }
.it-editor { position: relative; }
@media(prefers-reduced-motion:reduce) { .it-switch-thumb { transition: none; } }
</style>
