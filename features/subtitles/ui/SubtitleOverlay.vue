<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { PopoverAnchor, PopoverContent, PopoverRoot, SwitchRoot, SwitchThumb } from 'reka-ui';
import { translationLanguageCodes, translationLanguageKey } from '@/shared/languages';
import { SUBTITLE_DEFAULT_POSITION } from '@/shared/subtitles';
import type { createSubtitleController } from '../controller';

const props = defineProps<{ controller: ReturnType<typeof createSubtitleController>; buttonRoot: ShadowRoot; floating: boolean; container: HTMLElement }>();
const s = props.controller.state;
const t = props.controller.copy;
const triggerEl = ref<HTMLButtonElement | null>(null);
const warning = computed(() => !['subtitleReady', 'subtitleAcquiring', 'subtitleTranslating', 'subtitleSameLanguage', 'subtitleActive'].includes(s.status));
const displayTranslated = computed(() => s.translated.replace(/[，。]+$/gmu, ''));
const showTranslated = computed(() => s.mode !== 'original-only' && !!displayTranslated.value);
const showOriginal = computed(() => (s.mode !== 'translation-only' || (!s.officialTarget && !displayTranslated.value)) && !!s.original);

// 悬浮按钮悬停显隐
const hovered = ref(false);
const overButton = ref(false);
const focused = ref(false);
let hideTimer: ReturnType<typeof setTimeout> | undefined;
const floatingVisible = computed(() => !props.floating || s.open || hovered.value || overButton.value || focused.value);

function scheduleHide(delay: number) {
  clearTimeout(hideTimer);
  hideTimer = setTimeout(() => { hovered.value = false; }, delay);
}
function reveal(delay = 2500) {
  hovered.value = true;
  scheduleHide(delay);
}
function onContainerMove(e: PointerEvent) {
  if (e.pointerType !== 'touch') reveal(2500);
}
function onContainerLeave(e: PointerEvent) {
  if (e.pointerType !== 'touch') {
    clearTimeout(hideTimer);
    hovered.value = false;
  }
}
function onContainerDown(e: PointerEvent) {
  if (e.pointerType === 'touch') reveal(3000);
}

onMounted(() => {
  if (!props.floating) return;
  props.container.addEventListener('pointerenter', onContainerMove);
  props.container.addEventListener('pointermove', onContainerMove);
  props.container.addEventListener('pointerleave', onContainerLeave);
  props.container.addEventListener('pointerdown', onContainerDown, { passive: true });
});

watch(() => s.open, open => {
  if (!open && props.floating && hovered.value) scheduleHide(2500);
});

onBeforeUnmount(() => {
  clearTimeout(hideTimer);
  if (!props.floating) return;
  props.container.removeEventListener('pointerenter', onContainerMove);
  props.container.removeEventListener('pointermove', onContainerMove);
  props.container.removeEventListener('pointerleave', onContainerLeave);
  props.container.removeEventListener('pointerdown', onContainerDown);
});

function guard(event: Event) {
  if (!event.isTrusted) {
    event.preventDefault();
    event.stopImmediatePropagation();
  }
}

const retryableAcquireErrors = new Set([
  'subtitleNoResponse',
  'subtitleSourceRequestFailed',
  'subtitleAcquireFailed',
  'subtitleUnavailable',
  'subtitleNoTrack',
]);

function onButtonClick(event: MouseEvent) {
  if (!event.isTrusted) return;
  if (s.enabled) {
    s.open = !s.open;
    return;
  }
  if (warning.value && !retryableAcquireErrors.has(s.status)) {
    s.open = !s.open;
    return;
  }
  s.open = false;
  props.controller.click(event);
}

// 避免点击锚点按钮关闭时与外部点击冲突
function onInteractOutside(event: Event) {
  const original = (event as CustomEvent<{ originalEvent?: Event }>).detail?.originalEvent;
  const target = triggerEl.value;
  if (!target) return;
  if (original?.composedPath?.().includes(target) || original?.target === target) {
    event.preventDefault();
  }
}

let drag: { id: number; y: number; position: number; height: number } | undefined;
function down(e: PointerEvent) {
  if (e.button !== 0) return;
  const node = e.currentTarget as HTMLElement;
  drag = { id: e.pointerId, y: e.clientY, position: s.position, height: node.parentElement?.clientHeight ?? 400 };
  node.setPointerCapture(e.pointerId);
  e.stopPropagation();
}
function move(e: PointerEvent) {
  if (drag?.id === e.pointerId) {
    s.position = Math.max(4, Math.min(75, drag.position + (drag.y - e.clientY) / drag.height * 100));
  }
}
function up() {
  if (drag) {
    drag = undefined;
    props.controller.save();
  }
}
</script>
<template>
  <div class="subtitle-layer" translate="no">
    <div v-if="s.enabled && (showTranslated || showOriginal)" class="subtitle-lines" :class="s.backdrop === 'outline' ? 'style-outline' : 'style-pill'" :style="{ bottom: s.position + '%', fontSize: `calc(var(--wuji-subtitle-font, 20px) * ${s.scale / 100})` }" @pointerdown="down" @pointermove="move" @pointerup="up" @pointercancel="up" @click.stop>
      <div v-if="showTranslated" class="translated"><span class="line-text">{{ displayTranslated }}</span></div>
      <div v-if="showOriginal" class="original"><span class="line-text">{{ s.original }}</span></div>
    </div>
  </div>
  <PopoverRoot v-if="!s.disabled" v-model:open="s.open">
    <Teleport :to="buttonRoot">
      <PopoverAnchor as-child>
        <button
          ref="triggerEl"
          type="button"
          class="wuji-button"
          :class="{ enabled: s.enabled, busy: s.busy, warning, floating, visible: floatingVisible }"
          :aria-label="t('subtitleTitle')"
          :aria-expanded="s.open"
          :title="t(s.status)"
          @pointerenter="overButton = true"
          @pointerleave="overButton = false"
          @focus="focused = true"
          @blur="focused = false"
          @pointerdown.stop
          @click.stop.prevent="onButtonClick($event)"
        >
          <svg class="brand-svg" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <path class="brand-left" d="M3.2 7.2c1.1-.7 2.5-.6 3.1.4.4.7.1 2.2-.6 4.7-.5 1.7-.7 2.9-.3 3.5.5.7 1.7.4 3.1-1.3l2.2-2.7" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" />
            <path class="brand-right" d="M12.8 7.6l-1.9 5.9c-.4 1.3-.2 2.4.5 2.9.9.7 2.6.2 4.3-1.7 1.7-1.9 3.1-4.6 3.5-6.6.2-.9-.3-1.5-1.1-1.5-.8 0-1.3.5-1.3 1.2" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
          <i v-if="s.busy || warning" />
          <b v-if="s.enabled" />
        </button>
      </PopoverAnchor>
    </Teleport>
    <PopoverContent class="wuji-panel" :side="floating ? 'bottom' : 'top'" align="end" :side-offset="12" :collision-padding="8" @interact-outside="onInteractOutside" @click.capture="guard" @keydown.capture="guard" @pointerdown.capture="guard" @click.stop @pointerdown.stop @keydown.stop>
      <header>
        <span class="panel-brand" aria-hidden="true">
          <svg class="brand-svg" viewBox="0 0 24 24" fill="none">
            <path class="brand-left" d="M3.2 7.2c1.1-.7 2.5-.6 3.1.4.4.7.1 2.2-.6 4.7-.5 1.7-.7 2.9-.3 3.5.5.7 1.7.4 3.1-1.3l2.2-2.7" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" />
            <path class="brand-right" d="M12.8 7.6l-1.9 5.9c-.4 1.3-.2 2.4.5 2.9.9.7 2.6.2 4.3-1.7 1.7-1.9 3.1-4.6 3.5-6.6.2-.9-.3-1.5-1.1-1.5-.8 0-1.3.5-1.3 1.2" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
        </span>
        <strong>{{ t('subtitleTitle') }}</strong>
        <SwitchRoot :model-value="s.enabled" class="switch" :aria-label="t('subtitleTitle')" @update:model-value="value => value ? controller.enable() : controller.stop()">
          <SwitchThumb class="thumb" />
        </SwitchRoot>
      </header>
      <p role="status" :class="{ error: warning, busy: s.busy && !warning }">{{ t(s.status) }}</p>
      <label>{{ t('subtitleDisplay') }}</label>
      <div class="modes">
        <button v-for="mode in (['bilingual', 'translation-only', 'original-only'] as const)" :key="mode" type="button" :class="{ selected: s.mode === mode }" @click="controller.mode(mode)">
          {{ t(mode === 'bilingual' ? 'subtitleBilingual' : mode === 'translation-only' ? 'subtitleTranslation' : 'subtitleOriginal') }}
        </button>
      </div>
      <label>{{ t('subtitleLanguage') }}</label>
      <div class="languages">
        <select v-if="s.tracks.length && s.selectedTrack" :value="s.selectedTrack" :aria-label="t('subtitleSourceTrack')" @change="controller.track(($event.target as HTMLSelectElement).value)">
          <option v-for="track in s.tracks" :key="track.id" :value="track.id">{{ track.label || track.language || t('subtitleUnknown') }}{{ track.automatic ? ' · ' + t('subtitleAutomatic') : '' }}</option>
        </select>
        <span v-else>{{ s.sourceLanguage || t('subtitleUnknown') }}</span>
        <span>→</span>
        <select :value="s.target" :aria-label="t('subtitleTarget')" @change="controller.target(($event.target as HTMLSelectElement).value)">
          <option v-for="lang in translationLanguageCodes" :value="lang" :key="lang">{{ t(translationLanguageKey(lang)) }}</option>
        </select>
      </div>
      <div class="size">
        <span>{{ t('subtitleFont') }}</span>
        <div class="scale-stepper">
          <span class="scale-val">{{ s.scale }}%</span>
          <div class="stepper-btns">
            <button type="button" class="stepper-btn" :disabled="s.scale >= 130" :aria-label="t('subtitleFontIncrease')" :title="t('subtitleFontIncrease')" @click="s.scale += 10; controller.save()">
              <svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 7.5L6 4.5L9 7.5" /></svg>
            </button>
            <button type="button" class="stepper-btn" :disabled="s.scale <= 80" :aria-label="t('subtitleFontDecrease')" :title="t('subtitleFontDecrease')" @click="s.scale -= 10; controller.save()">
              <svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 4.5L6 7.5L9 4.5" /></svg>
            </button>
          </div>
        </div>
        <div class="size-tools">
          <div class="backdrop-seg">
            <button type="button" :class="{ selected: s.backdrop === 'pill' }" @click="controller.backdrop('pill')">{{ t('subtitleBackdropPill') }}</button>
            <button type="button" :class="{ selected: s.backdrop === 'outline' }" @click="controller.backdrop('outline')">{{ t('subtitleBackdropOutline') }}</button>
          </div>
          <button type="button" class="reset-btn" :class="{ dirty: Math.round(s.position) !== SUBTITLE_DEFAULT_POSITION }" :aria-label="t('subtitleReset')" :title="t('subtitleReset')" @click="s.position = SUBTITLE_DEFAULT_POSITION; controller.save()">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
              <path d="M3 3v5h5" />
            </svg>
          </button>
        </div>
      </div>
      <footer>
        <span>{{ t(s.context ? 'subtitleContext' : 'subtitleNoContext') }}</span>
        <span v-if="s.cached" class="cached-badge">{{ t('subtitleCached').replace('{count}', String(s.cached)) }}</span>
      </footer>
    </PopoverContent>
  </PopoverRoot>
</template>

