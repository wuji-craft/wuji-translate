<!--划词翻译弹窗-->
<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch, type ComponentPublicInstance } from 'vue';
import '@/assets/styles/theme.css';
import { useI18n } from 'vue-i18n';
import { Check, ChevronDown, ChevronUp, Copy, GripHorizontal, LoaderCircle, Pin, PinOff, Plug, Square, Volume2, VolumeX, X } from '@lucide/vue';
import { browser } from 'wxt/browser';
import TranslationLanguagePicker from '@/utils/TranslationLanguagePicker.vue';
import { getTranslationLanguageSettings, saveTranslationLanguage, type BuiltinModelProviderId, type ModelProviderId } from '@/services/settings';
import { isTranslationLanguage, translationLanguageKey, type TranslationLanguageCode } from '@/shared/languages';
import type { TranslationLanguageSettings } from '@/shared/settings.types';
import { playPronunciation, stopPronunciation, type PronunciationPlaybackState } from '@/services/pronunciation';
import type { SelectionMode, SelectionTranslationStatus } from '@/shared/selection-translation';
import deepseekLogo from '@/assets/providers/deepseek-color.png?inline';
import openaiLogo from '@/assets/providers/openai.png?inline';
import zhipuLogo from '@/assets/providers/zai.png?inline';
import qwenLogo from '@/assets/providers/qwen-color.png?inline';
import kimiLogo from '@/assets/providers/kimi-color.png?inline';

const props = defineProps<{
  sourceText: string;
  translatedText: string;
  contextMeaning?: string;
  contextSentence?: string;
  contextSelectionStart?: number;
  contextSelectionEnd?: number;
  contextTranslation?: string;
  selectionMode: SelectionMode;
  translationStatus: SelectionTranslationStatus;
  translationError?: string;
  modelName?: string;
  modelProvider?: ModelProviderId;
  embedded?: boolean;
  portalContainer?: HTMLElement;
}>();
const emit = defineEmits<{
  close: [];
  retry: [];
  targetChange: [value: TranslationLanguageCode];
  'update:pinned': [value: boolean];
  drag: [delta: { x: number; y: number }];
}>();
const { t } = useI18n();
const providerLogos: Record<BuiltinModelProviderId, string> = {
  deepseek: deepseekLogo, openai: openaiLogo, zhipu: zhipuLogo, qwen: qwenLogo, kimi: kimiLogo,
};
const engineLogo = computed(() => props.modelProvider && props.modelProvider !== 'custom'
  ? providerLogos[props.modelProvider] : undefined);
const engineName = computed(() => props.modelName || (props.modelProvider === 'custom' ? t('modelCustomName') : ''));
const settings = ref<TranslationLanguageSettings | null>(null);
const status = ref<'loading' | 'ready' | 'error'>('loading');
const saving = ref(false);
const feedback = ref('');
const pickerOpen = ref(false);
const pinned = ref(false);
const dragging = ref(false);
let dragPointer: { id: number; x: number; y: number; handle: HTMLElement } | undefined;

function startDrag(event: PointerEvent) {
  if (!event.isPrimary || event.button !== 0 || dragPointer) return;
  if (event.target instanceof Element && event.target.closest('button, .selection-header-actions')) return;
  const handle = event.currentTarget as HTMLElement;
  handle.setPointerCapture(event.pointerId);
  dragPointer = { id: event.pointerId, x: event.clientX, y: event.clientY, handle };
  dragging.value = true;
  event.preventDefault();
}

function moveDrag(event: PointerEvent) {
  if (!dragPointer || dragPointer.id !== event.pointerId) return;
  const delta = { x: event.clientX - dragPointer.x, y: event.clientY - dragPointer.y };
  dragPointer.x = event.clientX;
  dragPointer.y = event.clientY;
  emit('drag', delta);
}

function stopDrag(event?: PointerEvent) {
  if (!dragPointer || (event && dragPointer.id !== event.pointerId)) return;
  const { handle, id } = dragPointer;
  dragPointer = undefined;
  dragging.value = false;
  if (handle.hasPointerCapture(id)) handle.releasePointerCapture(id);
}
const languageButton = ref<HTMLButtonElement | null>(null);
const card = ref<HTMLElement | null>(null);
type TextPart = 'source' | 'target';
type SpeechStatus = 'idle' | PronunciationPlaybackState | 'error';
const textElements: Partial<Record<TextPart, HTMLElement>> = {};
const expanded = reactive({ source: false, target: false });
const overflowing = reactive({ source: false, target: false });
const copied = ref<TextPart | null>(null);
const speech = reactive<{ part: TextPart | null; status: SpeechStatus }>({ part: null, status: 'idle' });
let copyTimer: ReturnType<typeof setTimeout> | undefined;
let speechErrorTimer: ReturnType<typeof setTimeout> | undefined;
let speechRequestId = 0;
let resizeObserver: ResizeObserver | undefined;
let loadId = 0;
let disposed = false;
const blocks = computed(() => [
  { id: 'source' as const, text: props.sourceText, labelKey: 'selectionSource', copyKey: 'selectionCopySource' },
  { id: 'target' as const, text: props.translatedText, labelKey: 'selectionTarget', copyKey: 'selectionCopyTarget' },
]);
const contextSentenceParts = computed(() => {
  const text = props.contextSentence ?? '';
  const start = props.contextSelectionStart;
  const end = props.contextSelectionEnd;
  if (!Number.isInteger(start) || !Number.isInteger(end)
    || start === undefined || end === undefined
    || start < 0 || end <= start || end > text.length) {
    return [{ text, highlighted: false }];
  }
  return [
    { text: text.slice(0, start), highlighted: false },
    { text: text.slice(start, end), highlighted: true },
    { text: text.slice(end), highlighted: false },
  ].filter(part => part.text);
});
const showContextHighlight = computed(() => props.translationStatus !== 'error'
  && props.translatedText.trim().length > 0);
const targetLabel = computed(() => settings.value
  ? t(translationLanguageKey(settings.value.target))
  : t(status.value === 'loading' ? 'translationLanguageLoading' : 'settingNotConfigured'));
const translationErrorKey = computed(() => {
  const keys: Record<string, string> = {
    auth: 'translationAuthFailed',
    balance: 'selectionTranslationBalanceFailed',
    'rate-limit': 'selectionTranslationRateLimited',
    timeout: 'selectionTranslationTimeout',
    'too-long': 'selectionTranslationTooLong',
    'invalid-selection': 'selectionTranslationInvalidSelection',
  };
  return keys[props.translationError ?? ''] ?? 'selectionTranslationFailed';
});

async function loadLanguages() {
  const requestId = ++loadId;
  try {
    let value: TranslationLanguageSettings;
    if (props.embedded) {
      const response = await browser.runtime.sendMessage({ type: 'selection:settings' });
      if (!response?.ok || !response.settings) throw new Error('Language settings unavailable');
      value = response.settings;
    } else {
      value = await getTranslationLanguageSettings(browser.i18n.getUILanguage());
    }
    if (disposed || requestId !== loadId) return;
    settings.value = value;
    status.value = 'ready';
  } catch {
    if (!disposed && requestId === loadId) status.value = 'error';
  }
}

function handleSettingsChanged(changes: Record<string, unknown>, area: string) {
  if (area !== 'local' || saving.value) return;
  if ('translation:target' in changes || 'translation:recentTarget' in changes) void loadLanguages();
}

async function changeTargetLanguage(value: unknown) {
  if (status.value !== 'ready' || !settings.value || saving.value || !isTranslationLanguage(value)) return;
  pickerOpen.value = false;
  if (value === settings.value.target) return;
  saving.value = true;
  feedback.value = '';
  ++loadId;
  try {
    let recent: TranslationLanguageSettings['recentTarget'];
    if (props.embedded) {
      const response = await browser.runtime.sendMessage({ type: 'selection:set-target', target: value });
      if (!response?.ok || !response.settings) throw new Error('Language settings unavailable');
      recent = response.settings.recentTarget;
    } else {
      recent = await saveTranslationLanguage('target', value, settings.value.recentTarget);
    }
    if (disposed) return;
    settings.value = { ...settings.value, target: value, recentTarget: recent };
    emit('targetChange', value);
  } catch {
    if (!disposed) feedback.value = 'translationSaveFailed';
  } finally {
    saving.value = false;
    if (!disposed) void loadLanguages();
  }
}

function restoreLanguageFocus(event: Event) {
  event.preventDefault();
  languageButton.value?.focus();
}

function togglePin() {
  pinned.value = !pinned.value;
  emit('update:pinned', pinned.value);
}

function setTextElement(id: TextPart, element: Element | ComponentPublicInstance | null) {
  if (element instanceof HTMLElement) textElements[id] = element;
  else delete textElements[id];
}

function measureText() {
  for (const id of ['source', 'target'] as const) {
    const element = textElements[id];
    if (!element) continue;
    const lineHeight = Number.parseFloat(getComputedStyle(element).lineHeight);
    overflowing[id] = element.scrollHeight > lineHeight * (id === 'source' ? 4 : 6) + 2;
  }
}

function stopSpeech() {
  speechRequestId++;
  clearTimeout(speechErrorTimer);
  stopPronunciation();
  speech.part = null;
  speech.status = 'idle';
}

function speechLabel(id: TextPart): string {
  if (speech.part !== id) return t('selectionSpeechPlay');
  if (speech.status === 'loading') return t('selectionSpeechLoading');
  if (speech.status === 'playing') return t('selectionSpeechStop');
  if (speech.status === 'error') return t('selectionSpeechFailed');
  return t('selectionSpeechPlay');
}

function canPlaySpeech(id: TextPart, text: string): boolean {
  return !!text.trim() && (id === 'source' || props.translationStatus === 'success');
}

async function toggleSpeech(id: TextPart, text: string) {
  if (!canPlaySpeech(id, text)) return;
  if (speech.part === id && (speech.status === 'loading' || speech.status === 'playing')) {
    stopSpeech();
    return;
  }

  stopSpeech();
  const requestId = ++speechRequestId;
  speech.part = id;
  speech.status = 'loading';
  try {
    await playPronunciation({
      text,
      mode: props.selectionMode,
      language: id === 'target' ? settings.value?.target : undefined,
      context: id === 'source' ? props.contextSentence : undefined,
      onState(state) {
        if (requestId === speechRequestId) speech.status = state;
      },
    });
    if (requestId === speechRequestId) {
      speech.part = null;
      speech.status = 'idle';
    }
  } catch {
    if (requestId !== speechRequestId) return;
    speech.status = 'error';
    speechErrorTimer = setTimeout(() => {
      if (requestId === speechRequestId) {
        speech.part = null;
        speech.status = 'idle';
      }
    }, 1800);
  }
}

async function copyText(id: TextPart, text: string) {
  clearTimeout(copyTimer);
  try {
    await navigator.clipboard.writeText(text);
    if (disposed) return;
    copied.value = id;
    copyTimer = setTimeout(() => { copied.value = null; }, 1500);
  } catch {
    if (disposed) return;
    copied.value = null;
  }
}

watch(() => [props.sourceText, props.translatedText], async () => {
  expanded.source = false;
  expanded.target = false;
  copied.value = null;
  clearTimeout(copyTimer);
  await nextTick();
  measureText();
});
watch(() => props.sourceText, stopSpeech);
watch(() => props.translationStatus, value => {
  if (value !== 'success' && speech.part === 'target') stopSpeech();
});

onMounted(() => {
  browser.storage.onChanged.addListener(handleSettingsChanged);
  void loadLanguages();
  resizeObserver = new ResizeObserver(measureText);
  if (card.value) resizeObserver.observe(card.value);
  measureText();
});
onBeforeUnmount(() => {
  disposed = true;
  stopDrag();
  ++loadId;
  browser.storage.onChanged.removeListener(handleSettingsChanged);
  resizeObserver?.disconnect();
  clearTimeout(copyTimer);
  clearTimeout(speechErrorTimer);
  stopPronunciation();
});
</script>

<template>
  <section ref="card" class="selection-card" role="dialog" :aria-label="t('selectionTitle')">
    <header class="selection-header" :class="{ 'is-dragging': dragging }" @pointerdown="startDrag" @pointermove="moveDrag" @pointerup="stopDrag" @pointercancel="stopDrag" @lostpointercapture="stopDrag" @dragstart.prevent>
      <GripHorizontal class="selection-drag-icon" aria-hidden="true" />
      <div class="selection-brand">
        <img :src="browser.runtime.getURL('/icon/32.png')" alt="" />
      </div>
      <div class="selection-header-actions">
        <button ref="languageButton" type="button" class="selection-language" :aria-label="t('chooseTargetLanguage')" aria-haspopup="dialog" :aria-expanded="pickerOpen" :disabled="status !== 'ready' || saving" @click="pickerOpen = true">
          <span>{{ targetLabel }}</span><ChevronDown aria-hidden="true" />
        </button>
        <button type="button" class="selection-icon-button" :aria-label="t(pinned ? 'selectionUnpin' : 'selectionPin')" :title="t(pinned ? 'selectionUnpin' : 'selectionPin')" :aria-pressed="pinned" @click="togglePin">
          <PinOff v-if="pinned" class="selection-pin-icon" aria-hidden="true" /><Pin v-else class="selection-pin-icon" aria-hidden="true" />
        </button>
        <button type="button" class="selection-icon-button" :aria-label="t('selectionClose')" :title="t('selectionClose')" @click="emit('close')"><X aria-hidden="true" /></button>
      </div>
    </header>

    <div class="selection-body">
      <p v-if="saving" class="selection-feedback" role="status">{{ t('translationSaving') }}</p>
      <div v-if="status === 'error'" class="selection-feedback" role="alert">
        <span>{{ t('translationLanguageLoadFailed') }}</span>
        <button type="button" @click="loadLanguages">{{ t('retry') }}</button>
      </div>
      <p v-if="feedback" class="selection-feedback" role="alert">{{ t(feedback) }}</p>
      <section v-for="block in blocks" :key="block.id" class="selection-text-block" :class="block.id" :aria-label="t(block.labelKey)">
        <div v-if="block.id === 'target' && translationStatus === 'loading' && !block.text" class="selection-translation-state" role="status">
          <LoaderCircle class="selection-loading-icon" aria-hidden="true" />
          <span>{{ t('selectionTranslating') }}</span>
        </div>
        <div v-else-if="block.id === 'target' && translationStatus === 'error'" class="selection-translation-state is-error" role="alert">
          <span>{{ t(translationErrorKey) }}</span>
          <button type="button" @click="emit('retry')">{{ t('retry') }}</button>
        </div>
        <p v-else :ref="element => setTextElement(block.id, element)" class="selection-text" :class="{ 'is-collapsed': !expanded[block.id] }">
          <span>{{ block.text }}</span>
          <LoaderCircle v-if="block.id === 'target' && translationStatus === 'loading'" class="selection-loading-icon is-inline" aria-hidden="true" />
        </p>
        <div v-if="block.text && !(block.id === 'target' && translationStatus === 'error')" class="selection-text-actions">
          <button
            type="button"
            class="selection-icon-button selection-speech-button"
            :class="{ 'is-playing': speech.part === block.id && speech.status === 'playing', 'is-error': speech.part === block.id && speech.status === 'error' }"
            :disabled="!canPlaySpeech(block.id, block.text)"
            :aria-label="speechLabel(block.id)"
            :title="speechLabel(block.id)"
            @click="toggleSpeech(block.id, block.text)"
          >
            <LoaderCircle v-if="speech.part === block.id && speech.status === 'loading'" class="selection-loading-icon" aria-hidden="true" />
            <Square v-else-if="speech.part === block.id && speech.status === 'playing'" aria-hidden="true" />
            <VolumeX v-else-if="speech.part === block.id && speech.status === 'error'" aria-hidden="true" />
            <Volume2 v-else aria-hidden="true" />
          </button>
          <button type="button" class="selection-icon-button" :disabled="!block.text" :aria-label="t(block.copyKey)" :title="t(block.copyKey)" @click="copyText(block.id, block.text)">
            <Check v-if="copied === block.id" aria-hidden="true" /><Copy v-else aria-hidden="true" />
          </button>
          <button v-if="overflowing[block.id]" type="button" class="selection-expand" :aria-expanded="expanded[block.id]" @click="expanded[block.id] = !expanded[block.id]">
            {{ t(expanded[block.id] ? 'selectionCollapse' : 'selectionShowAll') }}
            <ChevronUp v-if="expanded[block.id]" aria-hidden="true" /><ChevronDown v-else aria-hidden="true" />
          </button>
        </div>
      </section>
      <section v-if="contextMeaning || contextSentence || contextTranslation" class="selection-context">
        <h3 v-if="contextMeaning"><span class="selection-ai">{{ t('selectionAi') }}</span>{{ t('selectionMeaning') }}</h3>
        <p v-if="contextMeaning" class="selection-meaning">{{ contextMeaning }}</p>
        <details v-if="contextSentence || contextTranslation" class="selection-sentence" open>
          <summary>{{ t('selectionSentence') }}<ChevronDown aria-hidden="true" /></summary>
          <p v-if="contextSentence">
            <span
              v-for="(part, index) in contextSentenceParts"
              :key="index"
              :class="{
                'selection-context-highlight': part.highlighted,
                'is-visible': part.highlighted && showContextHighlight,
              }"
            >{{ part.text }}</span>
          </p>
          <p v-if="contextTranslation" class="selection-context-translation">{{ contextTranslation }}</p>
        </details>
      </section>
    </div>
    <footer class="selection-footer">
      <span v-if="engineName" class="selection-engine"><img v-if="engineLogo" :src="engineLogo" alt="" /><Plug v-else aria-hidden="true" /><span>{{ engineName }}</span></span>
      <span class="selection-footer-note">{{ t('selectionContextNote') }}</span>
    </footer>
    <TranslationLanguagePicker :open="pickerOpen" field="target" :model-value="settings?.target" :recent="settings?.recentTarget ?? []" :disabled="saving" :portal-container="portalContainer" @update:open="pickerOpen = $event" @select="changeTargetLanguage" @close-auto-focus="restoreLanguageFocus" />
  </section>
</template>

<style scoped>
.selection-card {
  display: flex;
  flex-direction: column;
  width: 450px;
  max-width: calc(100vw - 24px);
  max-height: min(690px, calc(100dvh - 24px));
  overflow: hidden;
  border: 1px solid var(--color-border);
  border-radius: 12px;
  background: var(--color-surface);
  color: var(--color-text);
  box-shadow: 0 16px 56px #2021241c, 0 3px 12px #20212408;
  font-family: var(--font-family);
  font-size: 14px;
  line-height: 1.5;
}
.selection-card, .selection-card * { box-sizing: border-box; }
.selection-card button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 0;
  min-height: 44px;
  border: 0;
  border-radius: 7px;
  padding: 0 8px;
  background: transparent;
  color: inherit;
  font: inherit;
  cursor: pointer;
}
.selection-card button:disabled { opacity: .45; cursor: default; }
.selection-card button:not(:disabled):active { background: var(--color-surface-hover); }
.selection-card :is(button, summary):focus-visible { outline: 2px solid var(--color-focus); outline-offset: -2px; }
.selection-card svg { flex: none; width: 18px; height: 18px; stroke-width: 1.75; }
.selection-card .selection-pin-icon { width: 16px; height: 16px; transform: rotate(45deg); }
.selection-card .selection-icon-button { width: 44px; flex: none; padding: 0; }
.selection-header { position: relative; display: flex; flex: none; align-items: center; justify-content: space-between; gap: 8px; padding: 4px 12px; border-bottom: 1px solid var(--color-border); cursor: grab; user-select: none; touch-action: none; }
.selection-header.is-dragging { cursor: grabbing; }
.selection-header .selection-drag-icon { position: absolute; top: 4px; left: 50%; width: 16px; height: 16px; transform: translateX(-50%); color: var(--color-text-secondary); opacity: 0; pointer-events: none; }
.selection-header:hover .selection-drag-icon, .selection-header.is-dragging .selection-drag-icon { opacity: 1; }
.selection-brand { display: flex; align-items: center; gap: 8px; font-weight: 600; white-space: nowrap; }
.selection-brand img { display: block; width: 24px; height: 24px; }
.selection-header-actions { display: flex; align-items: center; min-width: 0; }
.selection-card .selection-language { gap: 4px; max-width: 150px; font-size: 12px; }
.selection-language span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.selection-language svg { width: 14px; height: 14px; }
.selection-card button[aria-pressed='true'] { background: var(--color-highlight); }
.selection-body { padding: 12px 16px; overflow-y: auto; overscroll-behavior: contain; scrollbar-width: thin; }
.selection-text-block { padding: 12px; border-radius: 8px; background: var(--color-background); }
.selection-text-block + .selection-text-block { position: relative; margin-top: 17px; }
.selection-text-block + .selection-text-block::before { content: ''; position: absolute; top: -9px; left: 0; right: 0; border-top: 1px solid var(--color-border); }
.selection-text { margin: 0; color: var(--color-text-secondary); font-size: 16px; font-weight: 400; line-height: 1.65; white-space: pre-wrap; overflow-wrap: anywhere; }
.target .selection-text { color: var(--color-text); font-weight: 500; line-height: 1.7; }
.selection-translation-state { display: flex; align-items: center; gap: 8px; min-height: 44px; color: var(--color-text-secondary); font-size: 13px; }
.selection-translation-state.is-error { align-items: flex-start; flex-direction: column; }
.selection-translation-state.is-error button { min-height: 32px; padding-inline: 0; text-decoration: underline; }
.selection-loading-icon { animation: selection-spin .9s linear infinite; }
.selection-loading-icon.is-inline { display: inline; width: 14px; height: 14px; margin-left: 8px; vertical-align: -2px; color: var(--color-text-secondary); }
@keyframes selection-spin { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) { .selection-loading-icon { animation: none; } }
.selection-text.is-collapsed { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 4; overflow: hidden; }
.target .selection-text.is-collapsed { -webkit-line-clamp: 6; }
.selection-text-actions { display: flex; align-items: center; gap: 4px; margin-top: 6px; }
.selection-text-actions .selection-icon-button { background: var(--color-surface-hover); color: var(--color-text-secondary); }
.selection-text-actions .selection-speech-button.is-playing { color: var(--color-text); }
.selection-text-actions .selection-speech-button.is-error { color: var(--color-danger); }
.selection-card .selection-expand { gap: 4px; margin-left: auto; padding: 0 2px 0 6px; color: var(--color-text-secondary); font-size: 12px; white-space: nowrap; }
.selection-expand svg { width: 14px; height: 14px; }
.selection-context { margin-top: 12px; padding-top: 12px; border-top: 1px solid var(--color-border); }
.selection-context h3 { display: flex; align-items: center; gap: 7px; margin: 0; font-size: 12px; font-weight: 500; }
.selection-ai { padding: 2px 4px; border: 1px solid #eee3b9; border-radius: 4px; background: var(--color-highlight); color: #6d6034; font-size: 9px; }
.selection-meaning { margin: 7px 0 12px; color: var(--color-text-secondary); font-size: 13px; line-height: 1.8; overflow-wrap: anywhere; }
.selection-sentence { padding: 8px 12px 12px; border-radius: 8px; background: var(--color-background); }
.selection-sentence summary { display: flex; align-items: center; justify-content: space-between; min-height: 44px; list-style: none; color: var(--color-text-secondary); font-size: 12px; cursor: pointer; }
.selection-sentence summary::-webkit-details-marker { display: none; }
.selection-sentence summary svg { width: 14px; height: 14px; transform: rotate(-90deg); }
.selection-sentence[open] summary svg { transform: none; }
.selection-sentence p { margin: 6px 0 0; color: var(--color-text-secondary); font-size: 12px; line-height: 1.8; white-space: pre-wrap; overflow-wrap: anywhere; }
.selection-context-highlight { text-decoration-line: underline; text-decoration-style: wavy; text-decoration-color: transparent; text-decoration-thickness: 1.5px; text-underline-offset: 4px; text-decoration-skip-ink: none; transition: text-decoration-color 200ms ease-out; }
.selection-context-highlight.is-visible { text-decoration-color: #22c55e; }
@media (prefers-reduced-motion: reduce) { .selection-context-highlight { transition: none; } }
.selection-sentence .selection-context-translation { color: var(--color-text); }
.selection-footer { display: flex; flex: none; align-items: center; justify-content: space-between; gap: 12px; padding: 10px 16px; border-top: 1px solid var(--color-border); color: var(--color-text-secondary); font-size: 12px; }
.selection-footer span { overflow-wrap: anywhere; }
.selection-engine { display: inline-flex; align-items: center; gap: 7px; min-width: 0; }
.selection-engine img, .selection-engine svg { flex: none; width: 18px; height: 18px; object-fit: contain; }
.selection-footer .selection-footer-note { margin-left: auto; font-size: 10px; }
.selection-feedback { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; margin: 0 0 8px; color: var(--color-text-secondary); font-size: 12px; }
@media (hover: hover) { .selection-card button:not(:disabled):hover { background: var(--color-surface-hover); } }
@media (max-width: 380px) {
  .selection-header { padding-inline: 8px; gap: 4px; }
  .selection-brand { gap: 5px; font-size: 12px; }
  .selection-brand img { width: 20px; height: 20px; }
  .selection-card .selection-language { max-width: 100px; padding-inline: 4px; }
  .selection-body { padding: 12px; }
}
</style>
