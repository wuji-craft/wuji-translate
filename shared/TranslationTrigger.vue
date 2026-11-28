<!-- 翻译圆点触发-->
<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue';

const props = defineProps<{
  x: number;
  y: number;
  label: string;
  ariaLabel: string;
  errorText?: string;
  forceExpanded?: boolean;
}>();
const emit = defineEmits<{ translate: [] }>();
const expanded = ref(false);
const focused = ref(false);
const hovered = ref(false);
let timer: ReturnType<typeof setTimeout> | undefined;
const isExpanded = computed(() => expanded.value || focused.value || props.forceExpanded);
const opensUp = computed(() => props.y + 36 > window.innerHeight);
const placement = computed(() => {
  const size = Math.min(28, Math.max(6, window.innerWidth - 16));
  const center = Math.max(size / 2 + 8, Math.min(props.x, window.innerWidth - size / 2 - 8));
  // 热区包含原来的圆点
  const left = Math.min(props.x - 18, center - size / 2 - 2);
  const right = Math.max(props.x + 18, center + size / 2 + 2);
  return { size, left, hitWidth: right - left, shift: center - props.x,
    errorLeft: Math.max(8, Math.min(props.x - 110, window.innerWidth - 228)) };
});

function hover(value: boolean) {
  if (hovered.value === value) return;
  hovered.value = value;
  clearTimeout(timer);
  if (value) expanded.value = true;
  else timer = setTimeout(() => { expanded.value = false; }, 150);
}

function moveNearDot(event: MouseEvent) {
  // 移动到圆点才展开
  hover(isExpanded.value || Math.hypot(event.clientX - props.x, event.clientY - props.y) <= 8);
}

function blur() {
  focused.value = false;
  if (!hovered.value) expanded.value = false;
}

onBeforeUnmount(() => clearTimeout(timer));
</script>

<template>
  <button
    type="button"
    class="selection-trigger"
    :class="{ 'is-expanded': isExpanded, 'opens-up': opensUp }"
    :style="{
      '--trigger-x': `${props.x}px`, '--trigger-top': `${props.y}px`,
      '--trigger-width': `${placement.size}px`, '--trigger-hit-width': `${placement.hitWidth}px`,
      '--trigger-hit-left': `${placement.left}px`, '--trigger-shift': `${placement.shift}px`,
      '--trigger-error-left': `${placement.errorLeft}px`,
    }"
    :aria-label="props.ariaLabel"
    @mousemove="moveNearDot"
    @mouseleave="hover(false)"
    @focus="focused = true"
    @blur="blur"
    @pointerdown.prevent
    @click="emit('translate')"
  >
    <span class="selection-trigger-dot" aria-hidden="true"></span>
    <span class="selection-trigger-shape" aria-hidden="true">{{ props.label }}</span>
    <span v-if="props.errorText" class="selection-trigger-error" role="alert">{{ props.errorText }}</span>
  </button>
</template>

<style>
.selection-trigger {
  all: initial;
  position: fixed;
  --hit-top: 18px;
  --button-height: 26px;
  --button-top: calc(var(--hit-top) - 3px);
  top: calc(var(--trigger-top) - var(--hit-top));
  left: var(--trigger-hit-left);
  box-sizing: border-box;
  width: var(--trigger-hit-width);
  height: 36px;
  cursor: pointer;
  user-select: none;
  -webkit-tap-highlight-color: transparent;
  font-family: var(--font-family);
}
.selection-trigger-dot, .selection-trigger-shape {
  position: absolute;
  box-sizing: border-box;
  border-radius: 999px;
  background: #202124;
  color: #fff;
  border: 1px solid #555;
  pointer-events: none;
}
.selection-trigger-dot {
  left: calc(var(--trigger-x) - var(--trigger-hit-left));
  top: var(--hit-top);
  width: 6px;
  height: 6px;
  transform: translate(-50%, -50%);
  transition: opacity 160ms ease;
}
.selection-trigger-shape {
  left: calc(var(--trigger-x) - var(--trigger-hit-left) + var(--trigger-shift));
  top: var(--button-top);
  display: grid;
  place-items: center;
  width: var(--trigger-width);
  height: var(--button-height);
  font-size: 12px;
  font-weight: 600;
  line-height: 1;
  white-space: nowrap;
  opacity: 0;
  transform: translateX(calc(-50% + 4px)) scale(.86);
  transition: opacity 160ms ease, transform 180ms cubic-bezier(.2, .9, .3, 1);
}
/* 保留圆点及按钮热区 */
.selection-trigger.is-expanded { height: 54px; }
.selection-trigger.is-expanded.opens-up { --hit-top: 36px; --button-top: calc(var(--hit-top) - var(--button-height) + 3px); }
.selection-trigger.is-expanded .selection-trigger-dot { opacity: 0; }
.selection-trigger.is-expanded .selection-trigger-shape { opacity: 1; transform: translateX(-50%) scale(1); }
.selection-trigger:focus-visible .selection-trigger-shape { outline: 2px solid #202124; outline-offset: 4px; }
.selection-trigger:active .selection-trigger-shape { background: #36383c; }
.selection-trigger-error { position: fixed; top: calc(var(--trigger-top) + 40px); left: var(--trigger-error-left); box-sizing: border-box; width: min(220px, calc(100vw - 16px)); padding: 8px; border-radius: 8px; background: #202124; color: #fff; font: 12px/1.5 var(--font-family); box-shadow: 0 0 1px 1.5px #fff; pointer-events: none; }
@media (hover: none), (pointer: coarse) {
  .selection-trigger, .selection-trigger.is-expanded { height: 54px; --button-height: 36px; }
  .selection-trigger.opens-up { --hit-top: 36px; --button-top: calc(var(--hit-top) - var(--button-height) + 3px); }
  .selection-trigger .selection-trigger-dot { opacity: 0; }
  .selection-trigger .selection-trigger-shape { opacity: 1; transform: translateX(-50%) scale(1); }
}
@media (prefers-reduced-motion: reduce) {
  .selection-trigger-dot, .selection-trigger-shape { transition: none; }
  .selection-trigger-shape { transform: translateX(-50%) scale(1); }
}
</style>
