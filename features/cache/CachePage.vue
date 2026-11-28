<!--缓存管理页面-->
<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { browser } from 'wxt/browser';
import { Layers, RefreshCw, Settings, Trash2 } from '@lucide/vue';
import { DialogClose, DialogContent, DialogDescription, DialogOverlay, DialogPortal, DialogRoot, DialogTitle } from 'reka-ui';
import type { CacheClearTarget, CacheManagementResult, CacheSummary } from '../../services/translation/translation-cache-store';
import { showToast } from '../../utils/toast';
import SiteIcon from '../../utils/SiteIcon.vue';

const { t, locale } = useI18n();
const summary = ref<CacheSummary>();
const loading = ref(false);
const busy = ref(false);
const error = ref(false);
const clearError = ref(false);
const pending = ref<CacheClearTarget>();
const refreshButton = ref<HTMLButtonElement>();
let requestId = 0;
let disposed = false;
const percent = computed(() => summary.value ? summary.value.bytes / summary.value.maxBytes * 100 : 0);
const pendingSite = computed(() => pending.value?.scope === 'site' ? pending.value.site : '');
function number(value: number) { return new Intl.NumberFormat(locale.value).format(value); }
function size(bytes: number | null | undefined) {
  if (bytes === undefined) return '—';
  if (bytes === null) return t('cacheUnavailable');
  if (bytes > 0 && bytes < 10_000) return '<0.01 MB';
  return `${new Intl.NumberFormat(locale.value, { maximumFractionDigits: 2 }).format(bytes / 1_000_000)} MB`;
}
function siteName(site: string) {
  try {
    const url = new URL(site);
    return url.protocol === 'https:' ? url.host : site;
  } catch { return site; }
}
async function send(message: object): Promise<CacheManagementResult> {
  try {
    return await browser.runtime.sendMessage({ type: 'translation-cache', ...message })
      ?? { ok: false, error: 'storage' };
  } catch { return { ok: false, error: 'storage' }; }
}
async function load() {
  const id = ++requestId;
  loading.value = true;
  error.value = false;
  const result = await send({ action: 'summary' });
  if (disposed || id !== requestId) return false;
  loading.value = false;
  if (result.ok && result.action === 'summary') { summary.value = result.data; return true; }
  error.value = true;
  return false;
}
function askClear(target: CacheClearTarget) {
  if (loading.value || busy.value) return;
  clearError.value = false;
  pending.value = target;
}
async function clear() {
  if (!pending.value || busy.value) return;
  busy.value = true;
  clearError.value = false;
  const result = await send({ action: 'clear', target: pending.value });
  if (disposed) return;
  if (result.ok && result.action === 'clear') {
    pending.value = undefined;
    summary.value = undefined;
    const refreshed = await load();
    if (!disposed) showToast(t(refreshed ? 'cacheClearSuccess' : 'cacheClearedRefreshFailed'));
  } else clearError.value = true;
  busy.value = false;
  if (!pending.value) { await nextTick(); refreshButton.value?.focus(); }
}
function closeConfirmation(open: boolean) { if (!open && !busy.value) pending.value = undefined; }
function restoreFocus(event: Event) { event.preventDefault(); refreshButton.value?.focus(); }
onMounted(() => { void load(); });
onBeforeUnmount(() => { disposed = true; requestId++; });
</script>

<template>
  <div class="cache-page" :aria-busy="loading || busy">
    <p v-if="error" class="cache-error" role="alert">{{ t('cacheLoadFailed') }} <button class="cache-link" :disabled="loading || busy" @click="load()">{{ t('cacheRetry') }}</button></p>
    <p v-if="loading" class="cache-status" role="status">{{ t('cacheLoading') }}</p>
    <section class="cache-card" aria-labelledby="cache-overview-title">
      <header class="cache-heading">
        <h2 id="cache-overview-title">{{ t('optionsCacheSection') }}</h2>
        <button class="cache-button cache-danger" :disabled="loading || busy || !summary?.count" @click="askClear({ scope: 'all' })"><Trash2 aria-hidden="true" />{{ t('cacheClearAll') }}</button>
      </header>
      <div class="cache-metrics">
        <div><strong>{{ summary ? t('cacheEntries', { count: number(summary.count) }) : '—' }}</strong><span>{{ t('cacheCount') }}</span></div>
        <div><strong>{{ size(summary?.bytes) }}</strong><span>{{ t('cacheSizeEstimate') }}</span></div>
        <div><strong>{{ size(summary?.maxBytes) }}</strong><span>{{ t('cacheCapacity') }}</span></div>
      </div>
      <div class="cache-usage"><progress :value="Math.min(percent, 100)" max="100" :aria-label="t('cacheUsage')" /><span>{{ summary ? `${new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(percent)}%` : '—' }}</span></div>
      <p class="cache-muted cache-expiry">{{ t('cacheExpiryHint') }}</p>
    </section>

    <section class="cache-card" aria-labelledby="cache-sites-title">
      <header class="cache-heading"><h2 id="cache-sites-title">{{ t('cacheSites') }}</h2><button ref="refreshButton" class="cache-button" :disabled="loading || busy" @click="load()"><RefreshCw :class="{ 'cache-spinning': loading }" aria-hidden="true" />{{ t('cacheRefresh') }}</button></header>
      <div v-if="summary?.sites.length" class="cache-table-scroll" tabindex="0" role="region" :aria-label="t('cacheSites')">
        <table class="cache-table">
          <thead><tr><th scope="col">{{ t('cacheWebsite') }}</th><th scope="col">{{ t('cacheCount') }}</th><th scope="col">{{ t('cacheEstimatedSize') }}</th><th scope="col">{{ t('cacheActions') }}</th></tr></thead>
          <tbody><tr v-for="site in summary.sites" :key="site.site">
            <th scope="row"><span class="cache-site"><SiteIcon :site="site.site" /><span :title="site.site">{{ siteName(site.site) }}</span></span></th>
            <td>{{ number(site.count) }}</td><td>{{ size(site.bytes) }}</td>
            <td><button class="cache-link cache-danger" :disabled="loading || busy" :aria-label="t('cacheClearSiteLabel', { site: site.site })" @click="askClear({ scope: 'site', site: site.site })">{{ t('cacheClear') }}</button></td>
          </tr></tbody>
        </table>
      </div>
      <p v-else class="cache-empty">{{ t(loading ? 'cacheLoading' : summary ? 'cacheEmpty' : 'cacheUnavailable') }}</p>
      <footer class="cache-site-footer cache-muted">{{ summary ? t('cacheSiteTotal', { count: number(summary.sites.length) }) : '—' }}</footer>
    </section>

    <section class="cache-card" aria-labelledby="cache-other-title">
      <header class="cache-heading"><h2 id="cache-other-title">{{ t('cacheOtherData') }}</h2></header>
      <div class="cache-storage-row"><span><Settings aria-hidden="true" />{{ t('cacheSettingsGlossary') }}</span><strong>{{ size(summary?.localBytes) }}</strong><span class="cache-muted">{{ t('cacheLocalStorage') }}</span></div>
      <div class="cache-storage-row"><span><Layers aria-hidden="true" />{{ t('cacheTemporaryData') }}</span><strong>{{ size(summary?.sessionBytes) }}</strong><span class="cache-muted">{{ t('cacheSessionStorage') }}</span></div>
    </section>
  </div>

  <DialogRoot :open="Boolean(pending)" @update:open="closeConfirmation">
    <DialogPortal><DialogOverlay class="cache-dialog-overlay" /><DialogContent class="cache-dialog" @close-auto-focus="restoreFocus" @escape-key-down="busy && $event.preventDefault()" @interact-outside="busy && $event.preventDefault()">
      <DialogTitle as="h2">{{ t(pending?.scope === 'all' ? 'cacheConfirmAllTitle' : 'cacheConfirmSiteTitle') }}</DialogTitle>
      <DialogDescription class="cache-dialog-description">{{ pending?.scope === 'all' ? t('cacheConfirmAll') : t('cacheConfirmSite', { site: pendingSite }) }}</DialogDescription>
      <p v-if="clearError" class="cache-error" role="alert">{{ t('cacheClearFailed') }}</p>
      <footer class="cache-dialog-footer"><DialogClose class="cache-button" :disabled="busy">{{ t('cacheCancel') }}</DialogClose><button class="cache-button cache-danger" :disabled="busy" @click="clear()">{{ t(busy ? 'cacheClearing' : 'cacheConfirm') }}</button></footer>
    </DialogContent></DialogPortal>
  </DialogRoot>
</template>

<style scoped>
.cache-page { display: grid; gap: 16px; }
.cache-card { min-width: 0; padding: 22px 24px; border: 1px solid var(--border); border-radius: 14px; background: var(--surface); }
.cache-heading { display: flex; align-items: center; justify-content: space-between; gap: 16px; min-height: 36px; padding-bottom: 16px; border-bottom: 1px solid var(--border); }
.cache-heading h2, .cache-dialog h2 { margin: 0; font-size: 16px; font-weight: 650; }
.cache-button { display: inline-flex; flex-shrink: 0; align-items: center; justify-content: center; gap: 8px; min-height: 36px; padding: 7px 12px; border: 1px solid var(--border); border-radius: 7px; background: var(--surface); font: inherit; font-size: 13px; }
.cache-button:hover:not(:disabled) { background: #f8fafc; }
.cache-button.cache-danger { border-color: #dc2626; }
.cache-danger { color: #b91c1c; }
button:disabled { cursor: default; opacity: .45; }
.cache-metrics { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); padding: 24px 0; }
.cache-metrics > div { display: grid; gap: 6px; padding-left: 24px; border-left: 1px solid var(--border); }
.cache-metrics > div:first-child { padding-left: 0; border-left: 0; }
.cache-metrics strong { font-size: clamp(20px, 2.2vw, 28px); font-weight: 700; font-variant-numeric: tabular-nums; }
.cache-metrics span, .cache-muted { color: var(--muted); font-size: 13px; }
.cache-usage { display: flex; align-items: center; gap: 16px; color: var(--muted); font-size: 13px; }
.cache-usage span { min-width: 48px; text-align: right; font-variant-numeric: tabular-nums; }
progress { display: block; flex: 1; min-width: 0; height: 10px; overflow: hidden; border: 0; border-radius: 10px; background: #e5e7eb; accent-color: #4b5058; }
progress::-webkit-progress-bar { background: #e5e7eb; border-radius: 10px; }
progress::-webkit-progress-value { background: #4b5058; border-radius: 10px; }
progress::-moz-progress-bar { background: #4b5058; border-radius: 10px; }
.cache-expiry { margin: 14px 0 0; line-height: 1.6; }
.cache-table-scroll { max-height: 420px; overflow: auto; scrollbar-gutter: stable; margin-top: 16px; }
.cache-table { width: 100%; border-collapse: separate; border-spacing: 0; text-align: left; font-size: 13px; }
.cache-table th, .cache-table td { padding: 11px 12px; border-bottom: 1px solid var(--border); }
.cache-table thead th { position: sticky; top: 0; z-index: 1; background: #f1f3f6; color: #4b5563; font-weight: 600; }
.cache-table tbody th { font-weight: 500; }
.cache-table td { white-space: nowrap; font-variant-numeric: tabular-nums; }
.cache-site { display: flex; align-items: center; gap: 12px; min-width: 160px; overflow-wrap: anywhere; }
.cache-link { min-height: 32px; padding: 5px 4px; font: inherit; text-decoration: underline; text-underline-offset: 3px; }
.cache-link.cache-danger { text-decoration: none; }
.cache-site-footer { padding-top: 14px; }
.cache-storage-row { display: grid; grid-template-columns: minmax(0, 1fr) auto 110px; gap: 24px; align-items: center; padding: 16px 8px; border-bottom: 1px solid var(--border); font-size: 14px; }
.cache-storage-row:last-child { padding-bottom: 0; border-bottom: 0; }
.cache-storage-row > span:first-child { display: flex; align-items: center; gap: 12px; }
.cache-storage-row > span:last-child { text-align: right; }
.cache-storage-row strong { font-size: 14px; font-weight: 600; white-space: nowrap; }
.cache-error { margin: 0; color: #b91c1c; font-size: 13px; line-height: 1.6; }
.cache-status, .cache-empty { color: var(--muted); font-size: 14px; }
.cache-empty { padding: 30px 12px; text-align: center; }
.cache-dialog-overlay { position: fixed; inset: 0; z-index: 80; background: #0f172a55; }
.cache-dialog { position: fixed; z-index: 81; top: 50%; left: 50%; transform: translate(-50%, -50%); width: min(440px, calc(100vw - 32px)); max-height: calc(100dvh - 32px); overflow: auto; padding: 24px; border: 1px solid var(--border); border-radius: 14px; background: var(--surface); box-shadow: 0 18px 60px #0f172a26; }
.cache-dialog-description { margin: 18px 0; font-size: 14px; line-height: 1.7; color: var(--muted); overflow-wrap: anywhere; }
.cache-dialog-footer { display: flex; justify-content: flex-end; gap: 10px; margin-top: 22px; }
.cache-spinning { animation: cache-spin 1s linear infinite; }
@keyframes cache-spin { to { transform: rotate(360deg); } }
@media (max-width: 700px) {
  .cache-card { padding: 16px; }
  .cache-heading { gap: 8px; }
  .cache-heading h2 { font-size: 15px; }
  .cache-metrics { grid-template-columns: 1fr; gap: 16px; padding: 20px 0; }
  .cache-metrics > div { padding-left: 0; border: 0; }
  .cache-metrics strong { font-size: 24px; }
  .cache-button, .cache-link { min-height: 44px; }
  .cache-table { min-width: 520px; }
  .cache-table-scroll { max-height: 360px; }
  .cache-storage-row { grid-template-columns: minmax(0, 1fr) auto; gap: 8px 12px; padding-inline: 0; }
  .cache-storage-row > span:last-child { grid-column: 1 / -1; text-align: left; padding-left: 32px; }
}
@media (prefers-reduced-motion: reduce) { .cache-spinning { animation: none; } }
</style>
