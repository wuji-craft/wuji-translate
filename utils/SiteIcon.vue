<script lang="ts">
// 本页失败缓存
const failedIcons = new Set<string>();
</script>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { browser } from 'wxt/browser';

const props = withDefaults(defineProps<{ site: string; size?: number }>(), { size: 28 });
const mounted = ref(false);
const loadedSource = ref('');
const iconSize = computed(() => Number.isFinite(props.size) ? Math.min(128, Math.max(16, props.size)) : 28);
const siteUrl = computed(() => {
  try {
    const input = props.site.trim();
    const url = new URL(input.includes('://') ? input : `https://${input}`);
    return ['http:', 'https:'].includes(url.protocol) && url.hostname ? url : undefined;
  } catch { return undefined; }
});
const letter = computed(() => Array.from(siteUrl.value?.hostname.replace(/^www\./u, '') ?? '')[0]?.toUpperCase() || '?');
const source = computed(() => {
  if (!siteUrl.value) return '';
  try {
    const url = new URL(browser.runtime.getURL('/_favicon/?'));
    if (url.protocol !== 'chrome-extension:') return '';
    url.searchParams.set('pageUrl', `${siteUrl.value.origin}/`);
    url.searchParams.set('size', String(iconSize.value > 32 ? 64 : 32));
    return url.href;
  } catch { return ''; }
});

function rememberFailure(url: string) {
  failedIcons.add(url);
  if (failedIcons.size > 200) failedIcons.delete(failedIcons.values().next().value!);
}

watch([source, mounted], ([url, ready], _, onCleanup) => {
  loadedSource.value = '';
  if (!ready || !url || failedIcons.has(url)) return;
  const image = new Image();
  let active = true;
  const timer = setTimeout(() => {
    if (!active) return;
    active = false;
    rememberFailure(url);
    image.onload = image.onerror = null;
  }, 2000);
  image.onload = () => {
    if (!active) return;
    clearTimeout(timer);
    loadedSource.value = url;
  };
  image.onerror = () => {
    if (!active) return;
    clearTimeout(timer);
    rememberFailure(url);
  };
  onCleanup(() => {
    active = false;
    clearTimeout(timer);
    image.onload = image.onerror = null;
  });
  image.src = url;
});

function displayFailed() {
  if (loadedSource.value) rememberFailure(loadedSource.value);
  loadedSource.value = '';
}

onMounted(() => { mounted.value = true; });
onBeforeUnmount(() => { mounted.value = false; });
</script>

<template>
  <span class="site-icon" aria-hidden="true" :style="{ width: `${iconSize}px`, height: `${iconSize}px`, fontSize: `${iconSize * 13 / 28}px` }">
    <img v-if="loadedSource" :key="loadedSource" :src="loadedSource" alt="" @error="displayFailed">
    <span v-else>{{ letter }}</span>
  </span>
</template>

<style scoped>
.site-icon { display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0; overflow: hidden; border-radius: 50%; background: #eef0f3; color: inherit; font-weight: 500; line-height: 1; }
.site-icon img { display: block; width: 72%; height: 72%; object-fit: contain; }
</style>
