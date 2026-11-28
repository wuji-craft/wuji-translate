<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue';
import { browser } from 'wxt/browser';
import { ArrowUpRight, X } from '@lucide/vue';
import { DialogClose, DialogContent, DialogDescription, DialogOverlay, DialogPortal, DialogRoot, DialogTitle } from 'reka-ui';
import { useI18n } from 'vue-i18n';
import { getInputTranslationSettings, saveInputTranslationTrigger } from '@/services/input-translation-settings';
import { captureInputTranslationTrigger, formatInputTranslationTrigger, type InputTranslationTrigger } from '@/shared/input-translation';

const { t } = useI18n();
const platform = ref<string>();
const pageKey = ref<string>();
const trigger = ref<InputTranslationTrigger>();
const pageError = ref(false);
const inputError = ref(false);
const platformError = ref(false);
const actionError = ref(false);
const open = ref(false);
const saving = ref(false);
const draft = ref<InputTranslationTrigger | null>(null);
const recordError = ref('');
const saveError = ref(false);
const recorder = ref<HTMLInputElement>();
const editButton = ref<HTMLButtonElement>();
let disposed = false;
let pageRevision = 0;
let inputRevision = 0;
const isMac = computed(() => platform.value === 'mac');
const canEdit = computed(() => !!trigger.value && !!platform.value && !platformError.value && !inputError.value);
const help = computed(() => t(isMac.value ? 'shortcutsRuleMac' : 'shortcutsRuleWindows'));
function inputLabel(value: InputTranslationTrigger) {
  return formatInputTranslationTrigger(value, isMac.value,
    t(value.type === 'triple-space' ? 'inputTranslationHintSpace' : 'inputTranslationSpace'));
}
const pageLabel = computed(() => {
  if (pageKey.value === undefined || !platform.value) return '—';
  if (!isMac.value) return pageKey.value;
  const symbols: Record<string, string> = { Ctrl: '⌃', MacCtrl: '⌃', Control: '⌃', Alt: '⌥', Option: '⌥', Shift: '⇧', Command: '⌘', Meta: '⌘' };
  return pageKey.value.split('+').map(key => symbols[key] ?? key).join('+');
});
async function loadPlatform() {
  try { const value = await browser.runtime.getPlatformInfo(); if (!disposed) { platform.value = value.os; platformError.value = false; } }
  catch { if (!disposed) platformError.value = true; }
}
async function loadPage() {
  const id = ++pageRevision;
  try {
    const commands = await browser.commands.getAll();
    if (disposed || id !== pageRevision) return;
    const command = commands.find(value => value.name === 'translate-page');
    if (!command) throw new Error('Page command unavailable');
    pageKey.value = command.shortcut ?? '';
    pageError.value = false;
  } catch { if (!disposed && id === pageRevision) { pageError.value = true; pageKey.value = undefined; } }
}
async function loadInput() {
  const id = ++inputRevision;
  try {
    const settings = await getInputTranslationSettings();
    if (!disposed && id === inputRevision) { trigger.value = settings.trigger; inputError.value = false; }
  } catch { if (!disposed && id === inputRevision) inputError.value = true; }
}
function refresh() { void loadPlatform(); void loadPage(); void loadInput(); }
function changed(changes: Record<string, unknown>, area: string) {
  if (area === 'local' && 'inputTranslation:trigger' in changes) void loadInput();
}
async function openBrowserSettings() {
  actionError.value = false;
  const url = /Edg\//.test(navigator.userAgent) ? 'edge://extensions/shortcuts' : 'chrome://extensions/shortcuts';
  try { await browser.tabs.create({ url }); }
  catch { if (!disposed) actionError.value = true; }
}
function edit() {
  if (!canEdit.value || !trigger.value) return;
  draft.value = { ...trigger.value };
  recordError.value = '';
  saveError.value = false;
  open.value = true;
}
function close(value: boolean) { if (!saving.value) open.value = value; }
function focusRecorder(event: Event) { event.preventDefault(); recorder.value?.focus(); }
function restoreFocus(event: Event) { event.preventDefault(); editButton.value?.focus(); }
function record(event: KeyboardEvent) {
  if (saving.value) { event.preventDefault(); return; }
  if (event.key === 'Escape' || event.key === 'Tab') return;
  event.preventDefault();
  event.stopPropagation();
  if (event.isComposing || event.keyCode === 229 || event.repeat) return;
  if (event.key === 'Backspace' || event.key === 'Delete') {
    draft.value = null; recordError.value = ''; saveError.value = false; return;
  }
  if (['Control', 'Alt', 'Shift', 'Meta'].includes(event.key)) return;
  const value = captureInputTranslationTrigger(event, isMac.value);
  if (!value) {
    recordError.value = event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey
      ? 'shortcutsShiftInvalid' : 'shortcutsCombinationInvalid';
    return;
  }
  draft.value = value; recordError.value = ''; saveError.value = false;
}
function reset() {
  if (saving.value) return;
  draft.value = { type: 'triple-space' }; recordError.value = ''; saveError.value = false;
  recorder.value?.focus();
}
async function save() {
  if (!draft.value || saving.value || recordError.value) return;
  saving.value = true; saveError.value = false;
  const value = { ...draft.value };
  try {
    await saveInputTranslationTrigger(value);
    if (!disposed) { trigger.value = value; open.value = false; }
  } catch { if (!disposed) saveError.value = true; }
  finally { if (!disposed) { saving.value = false; await nextTick(); if (saveError.value) recorder.value?.focus(); } }
}
onMounted(() => { refresh(); window.addEventListener('focus', refresh); browser.storage.onChanged.addListener(changed); });
onBeforeUnmount(() => { disposed = true; pageRevision++; inputRevision++; window.removeEventListener('focus', refresh); browser.storage.onChanged.removeListener(changed); });
</script>

<template>
  <div class="shortcuts-page">
    <p v-if="platformError" class="sc-error" role="alert">{{ t('shortcutsPlatformFailed') }} <button class="sc-link" @click="loadPlatform()">{{ t('inputTranslationRetry') }}</button></p>
    <section class="sc-card" aria-labelledby="sc-title">
      <header class="sc-heading"><h2 id="sc-title">{{ t('shortcutsCurrent') }}</h2></header>
      <div class="sc-row">
        <div class="sc-copy"><h3>{{ t('shortcutsPageTranslation') }}</h3><p>{{ t('shortcutsPageDescription') }}</p><p v-if="pageError" class="sc-error" role="alert">{{ t('shortcutsReadFailed') }} <button class="sc-link" @click="loadPage()">{{ t('inputTranslationRetry') }}</button></p><p v-if="actionError" class="sc-error" role="alert">{{ t('shortcutsOpenFailed') }}</p></div>
        <div class="sc-actions"><span v-if="pageKey === '' && !pageError" class="sc-key-label">{{ t('shortcutsUnassigned') }}</span><kbd v-else>{{ pageLabel }}</kbd><button class="sc-link" @click="openBrowserSettings">{{ t('shortcutsGoSettings') }}<ArrowUpRight aria-hidden="true" /></button></div>
      </div>
      <div class="sc-row">
        <div class="sc-copy"><h3>{{ t('optionsInputTitle') }}</h3><p>{{ t('shortcutsInputDescription') }}</p><p v-if="inputError" class="sc-error" role="alert">{{ t('inputTranslationLoadFailed') }} <button class="sc-link" @click="loadInput()">{{ t('inputTranslationRetry') }}</button></p></div>
        <div class="sc-actions"><kbd>{{ canEdit && trigger ? inputLabel(trigger) : '—' }}</kbd><button ref="editButton" class="sc-link" :disabled="!canEdit" @click="edit">{{ t('inputTranslationModify') }}</button></div>
      </div>
      <div class="sc-row"><div class="sc-copy"><h3>{{ t('shortcutsClose') }}</h3><p>{{ t('shortcutsCloseDescription') }}</p></div><div class="sc-actions"><kbd>Esc</kbd><span class="sc-fixed">{{ t('shortcutsFixed') }}</span></div></div>
    </section>
    <DialogRoot :open="open" @update:open="close">
      <DialogPortal>
        <DialogOverlay class="sc-overlay" />
        <DialogContent class="sc-dialog" :aria-busy="saving" @open-auto-focus="focusRecorder" @close-auto-focus="restoreFocus" @escape-key-down="saving && $event.preventDefault()" @interact-outside="saving && $event.preventDefault()">
          <div class="sc-dialog-heading"><DialogTitle class="sc-dialog-title">{{ t('shortcutsEditTitle') }}</DialogTitle><DialogClose class="sc-close" :disabled="saving" :aria-label="t('shortcutsDismiss')"><X aria-hidden="true" /></DialogClose></div>
          <label for="sc-recorder" class="sc-label">{{ t('shortcutsRecordLabel') }}</label>
          <input id="sc-recorder" ref="recorder" class="sc-recorder" readonly :disabled="saving" :value="draft ? inputLabel(draft) : ''" :placeholder="t('shortcutsPlaceholder')" aria-describedby="sc-rule sc-error" :aria-invalid="!!recordError" @keydown="record">
          <DialogDescription id="sc-rule" class="sc-rule">{{ help }}</DialogDescription>
          <p id="sc-error" class="sc-error" role="status">{{ recordError ? t(recordError) : saveError ? t('inputTranslationSaveFailed') : '' }}</p>
          <div class="sc-dialog-actions"><button class="sc-link sc-reset" :disabled="saving" @click="reset">{{ t('shortcutsReset') }}</button><DialogClose class="sc-button" :disabled="saving">{{ t('shortcutsCancel') }}</DialogClose><button class="sc-button sc-primary" :disabled="saving || !draft || !!recordError" @click="save">{{ t(saving ? 'shortcutsSaving' : 'shortcutsSave') }}</button></div>
        </DialogContent>
      </DialogPortal>
    </DialogRoot>
  </div>
</template>

<style scoped>
.shortcuts-page,.sc-dialog{color:var(--color-text);font-family:var(--font-family)}
.sc-card{background:var(--color-surface);border:1px solid var(--color-border);border-radius:var(--radius-card);overflow:hidden}
.sc-heading{padding:23px 26px;border-bottom:1px solid var(--color-border)}
.sc-heading h2{margin:0;font-size:var(--font-size-body);font-weight:var(--font-weight-medium)}
.sc-row{display:flex;align-items:center;justify-content:space-between;gap:24px;padding:26px;min-height:110px}
.sc-row+.sc-row{border-top:1px solid var(--color-border)}
.sc-copy{min-width:0}.sc-copy h3{margin:0 0 8px;font-size:var(--font-size-body);font-weight:var(--font-weight-medium)}
.sc-copy p{margin:0;font-size:var(--font-size-form);color:var(--color-text-secondary);line-height:1.8}
.sc-actions{display:grid;grid-template-columns:minmax(100px,auto) 120px;align-items:center;gap:24px;flex-shrink:0}
.sc-actions kbd{justify-self:center;max-width:240px;overflow-wrap:anywhere;font-family:inherit;font-size:var(--font-size-form);line-height:20px;border:1px solid var(--color-border);border-bottom-width:2px;border-radius:6px;background:var(--color-background);padding:5px 12px;text-align:center}
.sc-link{display:inline-flex;align-items:center;justify-content:center;gap:4px;min-height:var(--control-height);padding:4px 0;border:0;background:none;color:var(--color-text-secondary);font:inherit;font-size:var(--font-size-form);cursor:pointer}
.sc-link svg{width:15px;height:15px}.sc-link:hover:not(:disabled){color:var(--color-text);text-decoration:underline;text-underline-offset:4px}
.sc-key-label,.sc-fixed{font-size:var(--font-size-small);color:var(--color-text-secondary);text-align:center}
.sc-error,.sc-copy .sc-error{color:var(--color-danger);font-size:var(--font-size-small);line-height:1.8}.sc-error:empty{display:none}
.sc-overlay{position:fixed;inset:0;background:#20212466;z-index:50}
.sc-dialog{position:fixed;top:50%;left:50%;transform:translate(-50%,-50%);width:min(480px,calc(100vw - 40px));max-height:calc(100dvh - 40px);overflow:auto;box-sizing:border-box;background:var(--color-surface);border:1px solid var(--color-border);border-radius:var(--radius-card);padding:26px;z-index:51}
.sc-dialog-heading{display:flex;justify-content:space-between;align-items:center;gap:16px;margin-bottom:26px}.sc-dialog-title{margin:0;font-size:var(--font-size-title);font-weight:var(--font-weight-bold)}
.sc-close{display:grid;place-items:center;flex-shrink:0;width:44px;height:44px;margin:-10px -10px -10px 0;border:0;border-radius:var(--radius-control);background:none;color:var(--color-text-secondary);cursor:pointer}
.sc-label{display:block;margin-bottom:10px;font-size:var(--font-size-body)}
.sc-recorder{box-sizing:border-box;width:100%;min-height:50px;border:1px solid var(--color-input-border);border-radius:var(--radius-control);padding:12px;font:inherit;font-size:var(--font-size-action);color:var(--color-text);background:var(--color-surface)}
.sc-rule{margin:14px 0 0;font-size:var(--font-size-form);line-height:1.9;color:var(--color-text-secondary)}
.sc-dialog-actions{display:flex;gap:12px;align-items:center;justify-content:flex-end;margin-top:26px}.sc-reset{margin-right:auto}
.sc-button{min-height:44px;border:1px solid var(--color-border);border-radius:var(--radius-control);padding:8px 16px;background:var(--color-surface);color:var(--color-text);font:inherit;font-size:var(--font-size-form);cursor:pointer}
.sc-primary{background:var(--color-text);color:var(--color-on-primary);border-color:var(--color-text)}
.sc-button:hover:not(:disabled),.sc-close:hover:not(:disabled){background:var(--color-surface-hover)}.sc-primary:hover:not(:disabled){background:var(--color-primary-hover)}
.sc-dialog button:disabled,.sc-actions button:disabled,.sc-recorder:disabled{opacity:.45;cursor:not-allowed}
.sc-dialog :focus-visible,.sc-link:focus-visible{outline:2px solid var(--color-focus);outline-offset:3px}.sc-recorder:focus-visible{outline-offset:1px}
@media(max-width:900px){.sc-row{align-items:flex-start;flex-direction:column;gap:16px}.sc-actions{align-self:flex-end;max-width:100%}}
@media(max-width:700px){.sc-heading,.sc-row{padding:20px}.sc-actions{grid-template-columns:minmax(70px,auto) 110px;gap:12px}.sc-actions kbd{max-width:160px}.sc-dialog{padding:20px}.sc-dialog-actions{gap:8px}.sc-button{padding:8px 12px}}
</style>
