<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import { browser } from 'wxt/browser';
import { LoaderCircle } from '@lucide/vue';
import { ToastAction, ToastDescription, ToastPortal, ToastPositioner, ToastProvider, ToastRoot, type ToastObject } from 'reka-ui';
import { useI18n } from 'vue-i18n';

const props = defineProps<{
  anchor?: HTMLInputElement | HTMLTextAreaElement;
  pending: boolean;
  open: boolean;
  feedbackId: number;
  message: string;
  canUndo: boolean;
  portalContainer?: HTMLElement;
  hintOpen?: boolean;
  hintAnchor?: HTMLInputElement | HTMLTextAreaElement;
  hintMessage?: string;
  hintTrigger?: string;
}>();
const emit = defineEmits<{ undo: []; dismiss: []; hintDismiss: []; hintSettings: []; hintShown: [] }>();
const { t } = useI18n();
const positionedToast = computed<ToastObject>(() => ({ id: 'input-translation-feedback', open: props.open, updateKey: props.feedbackId }));
const loadingPosition = ref<{ left: string; top: string }>();
const logo = browser.runtime.getURL('/icon/32.png');
const hintElement = ref<HTMLElement>();
let hintNotified = false;
watch(() => props.hintOpen, () => { hintNotified = false; });
async function hintPlaced() {
  await nextTick();
  if (!props.hintOpen || hintNotified || !hintElement.value?.isConnected) return;
  const style = getComputedStyle(hintElement.value);
  if (style.visibility !== 'visible' || style.display === 'none') return;
  const rect = hintElement.value.getBoundingClientRect();
  if (!rect.width || !rect.height || rect.bottom <= 0 || rect.top >= window.innerHeight
    || rect.right <= 0 || rect.left >= window.innerWidth) return;
  hintNotified = true;
  emit('hintShown');
}
function dismiss(open: boolean) {
  if (open) return;
  emit('dismiss');
}

watch(() => [props.anchor, props.pending] as const, ([anchor, pending], _, onCleanup) => {
  loadingPosition.value = undefined;
  if (!anchor || !pending) return;
  const properties = ['color', '-webkit-text-fill-color', 'caret-color'];
  const previous = properties.map(name => ({ name, value: anchor.style.getPropertyValue(name), priority: anchor.style.getPropertyPriority(name) }));
  for (const name of properties) anchor.style.setProperty(name, 'transparent', 'important');
  let frame = 0;
  function place() {
    if (!anchor?.isConnected) { loadingPosition.value = undefined; return; }
    const rect = anchor.getBoundingClientRect();
    const style = getComputedStyle(anchor);
    const left = `${style.direction === 'rtl'
      ? rect.right - (parseFloat(style.borderRightWidth) || 0) - (parseFloat(style.paddingRight) || 0) - 16
      : rect.left + (parseFloat(style.borderLeftWidth) || 0) + (parseFloat(style.paddingLeft) || 0)}px`;
    const top = `${anchor instanceof HTMLTextAreaElement
      ? rect.top + (parseFloat(style.borderTopWidth) || 0) + (parseFloat(style.paddingTop) || 0)
      : rect.top + (rect.height - 16) / 2}px`;
    const visible = rect.bottom > 0 && rect.top < window.innerHeight && rect.right > 0 && rect.left < window.innerWidth;
    if (!visible) loadingPosition.value = undefined;
    else if (loadingPosition.value?.left !== left || loadingPosition.value?.top !== top) loadingPosition.value = { left, top };
    frame = requestAnimationFrame(place);
  }
  place();
  onCleanup(() => {
    cancelAnimationFrame(frame);
    for (const { name, value, priority } of previous) {
      // 保留网站后续改动
      if (anchor.style.getPropertyValue(name) !== 'transparent' || anchor.style.getPropertyPriority(name) !== 'important') continue;
      if (value) anchor.style.setProperty(name, value, priority);
      else anchor.style.removeProperty(name);
    }
  });
}, { flush: 'post', immediate: true });
</script>

<template>
  <ToastProvider :duration="3000" :disable-swipe="true" :label="t('toastNotifications')">
    <ToastPortal :to="portalContainer">
      <span v-if="pending && loadingPosition" class="it-loading" :style="loadingPosition" role="status"><LoaderCircle aria-hidden="true" /><span class="it-feedback-sr">{{ t('inputTranslationLoading') }}</span></span>
      <ToastPositioner v-if="hintOpen && hintAnchor" key="hint" :toast="{ id: 'input-translation-hint', open: true, updateKey: 0 }" :anchor="hintAnchor" side="top" align="start" :side-offset="open && anchor === hintAnchor ? 50 : 8" :collision-padding="12" :avoid-collisions="true" position-strategy="fixed" class="it-feedback-positioner" @placed="hintPlaced">
        <ToastRoot as="div" :open="true" :duration="Infinity" class="it-first-hint" @escape-key-down.prevent>
          <div ref="hintElement">
            <ToastDescription as="p" class="it-first-hint-copy">{{ hintMessage }}</ToastDescription>
            <div class="it-first-hint-actions"><kbd>{{ hintTrigger }}</kbd><button type="button" @pointerdown.prevent @click="emit('hintSettings')">{{ t('inputTranslationHintSettings') }}</button><button type="button" @pointerdown.prevent @click="emit('hintDismiss')">{{ t('inputTranslationHintGotIt') }}</button></div>
          </div>
        </ToastRoot>
      </ToastPositioner>
      <ToastPositioner v-if="open && anchor" :key="feedbackId" :toast="positionedToast" :anchor="anchor" side="top" align="start" :side-offset="8" :collision-padding="12" :avoid-collisions="true" :hide-when-detached="true" position-strategy="fixed" class="it-feedback-positioner">
        <ToastRoot as="div" :open="open" :duration="3000" class="it-feedback-pill" @update:open="dismiss">
          <img :src="logo" alt="" class="it-feedback-logo" width="16" height="16" />
          <ToastDescription as="span" class="it-feedback-copy">{{ message }}</ToastDescription>
          <template v-if="canUndo"><span class="it-feedback-separator" aria-hidden="true" /><ToastAction :close-on-click="false" class="it-feedback-action" :alt-text="t('inputTranslationUndo')" @pointerdown.prevent @click="emit('undo')">{{ t('inputTranslationUndo') }}</ToastAction></template>
        </ToastRoot>
      </ToastPositioner>
    </ToastPortal>
  </ToastProvider>
</template>

<style>

/* 浮层使用独立样式 */
.it-feedback-positioner { z-index: 100; max-width: min(360px, calc(100vw - 24px)); }
.it-feedback-pill { box-sizing: border-box; display: flex; align-items: center; gap: 8px; width: max-content; max-width: min(360px, calc(100vw - 24px)); min-height: 34px; margin: 0; padding: 3px 6px 3px 10px; border: 1px solid #dededb; border-radius: 999px; background: #fff; color: #202124; box-shadow: 0 3px 12px #20212410; font: 12px/20px var(--font-family, system-ui, sans-serif); list-style: none; }
.it-feedback-logo { flex: none; width: 16px; height: 16px; border-radius: 4px; }
.it-feedback-copy { min-width: 0; margin: 0; overflow-wrap: anywhere; }
.it-feedback-separator { flex: none; width: 1px; height: 12px; background: #dededb; }
.it-feedback-action { flex: none; min-height: 28px; margin: 0; padding: 4px 8px; border: 0; border-radius: 999px; background: transparent; color: #595d64; font: inherit; white-space: nowrap; cursor: pointer; }
.it-feedback-action:hover { background: #efefec; color: #202124; }
.it-feedback-action:focus-visible { outline: 2px solid #525c79; outline-offset: -2px; }
@media(any-pointer:coarse) { .it-feedback-action { min-height: 44px; } }
.it-feedback-positioner,.it-loading { pointer-events: auto; }
.it-loading { position: fixed; z-index: 100; display: flex; align-items: center; width: 16px; height: 16px; color: #62666d; pointer-events: none; }
.it-loading > svg { width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 1.75; animation: it-loading-spin .9s linear infinite; }
.it-feedback-sr { position: absolute; width: 1px; height: 1px; padding: 0; overflow: hidden; clip: rect(0,0,0,0); white-space: nowrap; border: 0; }
@keyframes it-loading-spin { to { transform: rotate(360deg); } }
@media(prefers-reduced-motion:reduce) { .it-loading > svg { animation: none; } }
</style>

<style>
.it-first-hint { box-sizing: border-box; position: relative; width: max-content; max-width: min(360px, calc(100vw - 24px)); margin: 0; padding: 12px 14px 8px; border: 1px solid #36383c; border-radius: 10px; color: #fff; background: #202124; box-shadow: 0 3px 12px #20212420; font: 13px/1.6 var(--font-family, system-ui, sans-serif); list-style: none; }
.it-first-hint-copy { margin: 0 0 6px; overflow-wrap: anywhere; }
.it-first-hint-actions { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
.it-first-hint-actions kbd { flex: 1; min-width: 0; padding-right: 12px; color: #d7d9dd; font: 12px/1.6 var(--font-family, system-ui, sans-serif); overflow-wrap: anywhere; }
.it-first-hint-actions button { flex: none; min-height: 32px; margin: 0; padding: 4px 6px; border: 0; border-radius: 6px; color: #fff; background: transparent; font: inherit; cursor: pointer; }
.it-first-hint-actions button:hover { background: #47484b; }
.it-first-hint-actions button:focus-visible { outline: 2px solid #fff; outline-offset: -2px; }
.it-feedback-positioner[data-side=top] .it-first-hint::after,.it-feedback-positioner[data-side=bottom] .it-first-hint::after { content: ''; position: absolute; left: 18px; border: 6px solid transparent; pointer-events: none; }
.it-feedback-positioner[data-side=top] .it-first-hint::after { bottom: -12px; border-top-color: #202124; }
.it-feedback-positioner[data-side=bottom] .it-first-hint::after { top: -12px; border-bottom-color: #202124; }
@media(any-pointer:coarse) { .it-first-hint-actions button { min-height: 44px; } }
</style>
