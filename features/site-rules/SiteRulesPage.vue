<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { browser } from 'wxt/browser';
import { Search, Plus, Ellipsis, X } from '@lucide/vue';
import { TabsRoot, TabsList, TabsTrigger, SelectRoot, SelectTrigger, SelectValue, SelectPortal, SelectContent, SelectViewport, SelectItem, SelectItemText, DialogRoot, DialogPortal, DialogOverlay, DialogContent, DialogTitle, DialogDescription, DialogClose, DropdownMenuRoot, DropdownMenuTrigger, DropdownMenuPortal, DropdownMenuContent, DropdownMenuItem, SwitchRoot, SwitchThumb } from 'reka-ui';
import { showToast } from '../../utils/toast';
import SiteIcon from '../../utils/SiteIcon.vue';
import { defaultSiteRules, saveSiteRule } from '../../services/settings';
import { disabledSource, listManagedSites, managedRuleKeys, normalizeSite, removeManagedSite, saveManagedSite, type ManagedSite, type ManagedRule } from '../../services/site-rule-management';

const { t } = useI18n();
const labels: Record<ManagedRule, string> = { autoTranslate: 'siteAutoTranslate', selection: 'siteSelection', paragraph: 'siteParagraphTranslation' };
const tabs = ['all', 'enabled', 'disabled'] as const;
const tab = ref('all');
const query = ref('');
const feature = ref('all');
const state = ref('all');
const sites = ref<ManagedSite[]>([]);
const loading = ref(true);
const busy = ref(false);
const error = ref('');
const editor = ref(false);
const editing = ref(false);
const domain = ref('');
const draft = ref<ManagedSite>({ host: '', autoTranslate: null, selection: null, paragraph: null, disabled: false });
const fieldError = ref('');
const pending = ref<{ action: 'remove' | 'disable' | 'enable'; host: string }>();
let generation = 0;
let disposed = false;
const actual = (row: ManagedSite, key: ManagedRule) => row[key] ?? defaultSiteRules[key];
const blocked = (row: ManagedSite) => disabledSource(row, sites.value);
const inTab = (row: ManagedSite, value: string) => value === 'all' || (value === 'disabled' ? Boolean(blocked(row)) : !blocked(row));
const visible = computed(() => sites.value.filter(row => inTab(row, tab.value) && row.host.includes(query.value.trim().toLowerCase()) && (feature.value === 'all' || state.value === 'all' || actual(row, feature.value as ManagedRule) === (state.value === 'on'))));
const count = (value: string) => sites.value.filter(row => inTab(row, value)).length;
const confirmOpen = computed({ get: () => Boolean(pending.value), set: value => { if (!value && !busy.value) pending.value = undefined; } });
async function refresh() {
  const id = ++generation;
  try { const rows = await listManagedSites(); if (!disposed && id === generation) sites.value = rows; }
  catch { if (!disposed && id === generation) error.value = 'srLoadError'; }
  finally { if (!disposed && id === generation) loading.value = false; }
}
function changes(changed: Record<string, unknown>, area: string) {
  if (area === 'local' && Object.keys(changed).some(key => key.startsWith('siteRules:'))) void refresh();
}
function open(row?: ManagedSite) {
  editing.value = Boolean(row);
  domain.value = row?.host ?? '';
  draft.value = row ? { ...row } : { host: '', autoTranslate: null, selection: null, paragraph: null, disabled: tab.value === 'disabled' };
  fieldError.value = '';
  editor.value = true;
}
function cleanDomain() {
  if (editing.value || !domain.value.trim()) return;
  try { domain.value = normalizeSite(domain.value); fieldError.value = ''; }
  catch { fieldError.value = 'srInvalid'; }
}
async function mutate(task: () => Promise<void>) {
  if (busy.value) return;
  busy.value = true; error.value = '';
  try { await task(); return true; }
  catch { error.value = 'srSaveError'; return false; }
  finally { await refresh(); busy.value = false; }
}
async function toggle(row: ManagedSite, key: ManagedRule, value: boolean) {
  if (blocked(row)) return;
  if (await mutate(() => saveSiteRule(row.host, key, value))) showToast(t('srSaved'));
}
async function save() {
  let host: string;
  try { host = normalizeSite(domain.value); }
  catch { fieldError.value = 'srInvalid'; return; }
  if (!editing.value && sites.value.some(row => row.host === host)) { fieldError.value = 'srDuplicate'; return; }
  const row = { ...draft.value, host };
  if (await mutate(() => saveManagedSite(row))) {
    showToast(t('srSaved'));
    editor.value = false;
    query.value = ''; feature.value = 'all'; state.value = 'all';
    if (!inTab(row, tab.value)) tab.value = 'all';
  }
}
async function confirm() {
  const action = pending.value;
  if (!action) return;
  const row = sites.value.find(row => row.host === action.host);
  if (!row) { pending.value = undefined; return; }
  const ok = await mutate(() => action.action === 'remove' ? removeManagedSite(row.host) : browser.storage.local.set({ [`siteRules:${row.host}:disabled`]: action.action === 'disable' }));
  if (ok) { pending.value = undefined; showToast(t(action.action === 'remove' ? 'srRemoved' : 'srSaved')); }
}
function defaultLabel(key: ManagedRule) { return `${t('srDefault')}（${t(defaultSiteRules[key] ? 'srOn' : 'srOff')}）`; }
function updateDraft(key: ManagedRule, value: unknown) { draft.value[key] = value === 'default' ? null : value === 'true'; }
onMounted(() => { browser.storage.onChanged.addListener(changes); void refresh(); });
onBeforeUnmount(() => { disposed = true; generation++; browser.storage.onChanged.removeListener(changes); });
</script>

<template>
  <section class="sr-panel" :aria-label="t('optionsSitesTitle')" :aria-busy="loading || busy">
    <TabsRoot v-model="tab"><TabsList class="sr-tabs" :aria-label="t('srStatus')"><TabsTrigger v-for="item in tabs" :key="item" :value="item" class="sr-tab">{{ t(`srTab_${item}`) }}<small>{{ count(item) }}</small></TabsTrigger></TabsList></TabsRoot>
    <div class="sr-toolbar">
      <label class="sr-search"><Search aria-hidden="true" /><input v-model="query" type="search" :placeholder="t('srSearch')" :aria-label="t('srSearch')"></label>
      <div class="sr-filters">
        <SelectRoot v-model="feature" @update:model-value="state = 'all'"><SelectTrigger class="sr-button" :aria-label="t('srFeature')"><SelectValue /></SelectTrigger><SelectPortal><SelectContent class="sr-select" position="popper" :side-offset="5"><SelectViewport><SelectItem v-for="item in ['all', ...managedRuleKeys]" :key="item" :value="item" class="sr-option"><SelectItemText>{{ t(item === 'all' ? 'srAllFeatures' : labels[item as ManagedRule]) }}</SelectItemText></SelectItem></SelectViewport></SelectContent></SelectPortal></SelectRoot>
        <SelectRoot v-model="state" :disabled="feature === 'all'"><SelectTrigger class="sr-button" :aria-label="t('srStatus')"><SelectValue /></SelectTrigger><SelectPortal><SelectContent class="sr-select" position="popper" :side-offset="5"><SelectViewport><SelectItem v-for="item in ['all', 'on', 'off']" :key="item" :value="item" class="sr-option"><SelectItemText>{{ t(`srFilter_${item}`) }}</SelectItemText></SelectItem></SelectViewport></SelectContent></SelectPortal></SelectRoot>
        <button class="sr-button sr-primary" :disabled="busy || loading" @click="open()"><Plus aria-hidden="true" />{{ t('srAdd') }}</button>
      </div>
    </div>
    <p v-if="error" class="sr-error" role="alert">{{ t(error) }} <button class="sr-link" :disabled="busy" @click="error = ''; refresh()">{{ t('srRetry') }}</button></p>
    <div v-if="loading" class="sr-empty" role="status">{{ t('srLoading') }}</div>
    <template v-else>
      <div class="sr-scroll" tabindex="0" role="region" :aria-label="t('optionsSitesTitle')">
      <div class="sr-grid sr-head"><span>{{ t('srWebsite') }}</span><span v-for="key in managedRuleKeys" :key="key">{{ t(labels[key]) }}</span><span>{{ t('srActions') }}</span></div>
      <article v-for="row in visible" :key="row.host" class="sr-grid sr-row">
        <div class="sr-site"><SiteIcon :site="row.host" /><div><strong>{{ row.host }}</strong><span v-if="blocked(row)" class="sr-badge">{{ t('srTab_disabled') }}</span><p v-if="blocked(row)" class="sr-meta">{{ blocked(row)?.host === row.host ? t('srResumeHint') : `${t('srStoppedAt')} ${blocked(row)?.host}` }}</p></div></div>
        <div v-for="key in managedRuleKeys" :key="key" class="sr-rule"><span class="sr-mobile-label">{{ t(labels[key]) }}</span><SwitchRoot class="sr-switch" :model-value="actual(row, key)" :disabled="busy || Boolean(blocked(row))" :aria-label="`${row.host} ${t(labels[key])}`" @update:model-value="toggle(row, key, $event)"><SwitchThumb class="sr-thumb" /></SwitchRoot><small>{{ t(actual(row, key) ? 'srOn' : 'srOff') }}</small></div>
        <DropdownMenuRoot><DropdownMenuTrigger class="sr-icon" :disabled="busy" :aria-label="`${row.host} ${t('srActions')}`"><Ellipsis aria-hidden="true" /></DropdownMenuTrigger><DropdownMenuPortal><DropdownMenuContent class="sr-menu" :side-offset="5" align="end"><DropdownMenuItem class="sr-option" @select="open(row)">{{ t('srEdit') }}</DropdownMenuItem><DropdownMenuItem v-if="blocked(row) && blocked(row)?.host !== row.host" class="sr-option" @select="open(blocked(row))">{{ t('srSource') }}</DropdownMenuItem><DropdownMenuItem v-if="row.disabled" class="sr-option" @select="pending = { action: 'enable', host: row.host }">{{ t('srEnable') }}</DropdownMenuItem><DropdownMenuItem class="sr-option sr-danger" @select="pending = { action: 'remove', host: row.host }">{{ t('srRemove') }}</DropdownMenuItem></DropdownMenuContent></DropdownMenuPortal></DropdownMenuRoot>
      </article>
      <div v-if="!visible.length" class="sr-empty"><p>{{ t(sites.length ? 'srNoMatch' : 'srEmpty') }}</p><button v-if="sites.length" class="sr-button" @click="query = ''; feature = 'all'; state = 'all'">{{ t('srClear') }}</button><button v-else class="sr-button" :disabled="busy" @click="open()">{{ t('srAdd') }}</button></div>
      </div>
      <footer class="sr-footer"><span>{{ t('srCount') }} {{ visible.length }} {{ t('srCountUnit') }}</span><span>{{ t('srOnlyConfigured') }}</span></footer>
    </template>
  </section>
  <DialogRoot v-model:open="editor"><DialogPortal><DialogOverlay class="sr-overlay" /><DialogContent class="sr-dialog" :aria-describedby="undefined" @escape-key-down="busy && $event.preventDefault()" @pointer-down-outside="busy && $event.preventDefault()"><header><DialogTitle>{{ t(editing ? 'srEdit' : 'srAdd') }}</DialogTitle><DialogClose class="sr-icon" :disabled="busy" :aria-label="t('srClose')"><X aria-hidden="true" /></DialogClose></header><form @submit.prevent="save"><div class="sr-body"><label class="sr-field">{{ t('srDomain') }}<input v-model="domain" required :readonly="editing" :disabled="busy" :placeholder="t('srPlaceholder')" aria-describedby="sr-domain-hint" @blur="cleanDomain" @input="fieldError = ''"><small id="sr-domain-hint">{{ t('srDomainHint') }}</small></label><label v-for="key in managedRuleKeys" :key="key" class="sr-edit-rule"><span>{{ t(labels[key]) }}</span><SelectRoot :model-value="draft[key] === null ? 'default' : String(draft[key])" :disabled="busy" @update:model-value="updateDraft(key, $event)"><SelectTrigger class="sr-button" :aria-label="t(labels[key])"><SelectValue /></SelectTrigger><SelectPortal><SelectContent class="sr-select" position="popper" :side-offset="5"><SelectViewport><SelectItem v-for="option in ['default', 'true', 'false']" :key="option" :value="option" class="sr-option"><SelectItemText>{{ option === 'default' ? defaultLabel(key) : t(option === 'true' ? 'srOn' : 'srOff') }}</SelectItemText></SelectItem></SelectViewport></SelectContent></SelectPortal></SelectRoot></label><div class="sr-disable"><label><input v-model="draft.disabled" type="checkbox" :disabled="busy">{{ t('srDisable') }}</label><p>{{ t('srDisableHint') }}</p></div><p v-if="fieldError" class="sr-error" role="alert">{{ t(fieldError) }}</p><p v-if="error" class="sr-error" role="alert">{{ t(error) }}</p></div><footer class="sr-dialog-actions"><DialogClose class="sr-button" :disabled="busy">{{ t('srCancel') }}</DialogClose><button class="sr-button sr-primary" type="submit" :disabled="busy">{{ t('srSave') }}</button></footer></form></DialogContent></DialogPortal></DialogRoot>
  <DialogRoot v-model:open="confirmOpen"><DialogPortal><DialogOverlay class="sr-overlay" /><DialogContent class="sr-dialog" :aria-describedby="pending?.action === 'remove' ? undefined : 'sr-confirm-hint'" @escape-key-down="busy && $event.preventDefault()" @pointer-down-outside="busy && $event.preventDefault()"><div class="sr-body"><DialogTitle>{{ t(pending?.action === 'remove' ? 'srConfirmRemove' : pending?.action === 'disable' ? 'srConfirmDisable' : 'srConfirmEnable') }}</DialogTitle><DialogDescription v-if="pending?.action !== 'remove'" id="sr-confirm-hint" class="sr-confirm-hint">{{ pending?.host }} — {{ t(pending?.action === 'disable' ? 'srDisableHint' : 'srResumeHint') }}<span v-if="pending?.action === 'disable'"> {{ t('srDisableExample') }} shop.{{ pending.host }}</span></DialogDescription><p v-if="error" class="sr-error" role="alert">{{ t(error) }}</p></div><footer class="sr-dialog-actions"><DialogClose class="sr-button" :disabled="busy">{{ t('srCancel') }}</DialogClose><button class="sr-button sr-primary" :disabled="busy" @click="confirm">{{ t('srConfirm') }}</button></footer></DialogContent></DialogPortal></DialogRoot>
</template>

<style>
.sr-panel{border:1px solid var(--border);border-radius:14px;background:var(--surface);min-width:0}.sr-tabs{display:flex;gap:28px;padding:12px 26px 0;border-bottom:1px solid var(--border);overflow-x:auto}.sr-tab{position:relative;display:flex;align-items:center;gap:8px;padding:16px 0;font-size:14px;white-space:nowrap;color:var(--muted)}.sr-tab[data-state=active]{color:#0f172a;font-weight:600}.sr-tab[data-state=active]:after{content:'';position:absolute;bottom:0;left:0;right:0;height:2px;background:#0f172a}.sr-tab small{padding:2px 7px;background:#eef2f6;border-radius:6px;font-size:11px}.sr-toolbar{display:flex;flex-wrap:wrap;justify-content:space-between;gap:14px;padding:20px 26px}.sr-search{display:flex;align-items:center;gap:9px;border:1px solid var(--border);border-radius:8px;padding:0 12px;flex:1;min-width:160px;max-width:320px}.sr-search svg{width:17px;color:var(--muted)}.sr-search input{width:100%;min-width:0;border:0;background:none;padding:11px 0;font:inherit;font-size:13px;color:inherit}.sr-search:focus-within{outline:2px solid #0f172a;outline-offset:2px}.sr-search input:focus{outline:none}.sr-filters{display:flex;flex-wrap:wrap;gap:9px}.sr-button{display:inline-flex;align-items:center;justify-content:center;gap:8px;min-height:40px;padding:9px 13px;border:1px solid var(--border);border-radius:8px;background:#fff;font:inherit;color:inherit;font-size:13px;cursor:pointer}.sr-button:hover{background:#f8fafc}.sr-button svg{width:16px}.sr-primary{background:#0f172a;color:#fff;border-color:#0f172a}.sr-primary:hover{background:#1e293b}.sr-button:disabled,.sr-icon:disabled{opacity:.45;cursor:default}.sr-grid{display:grid;grid-template-columns:minmax(175px,1.8fr) repeat(3,minmax(82px,1fr)) 36px;gap:12px;align-items:center;padding-inline:26px}.sr-head{padding-block:12px;border-block:1px solid var(--border);background:#f1f5f9;color:var(--muted);font-size:12px}.sr-row{min-height:88px;padding-block:20px;border-bottom:1px solid var(--border)}.sr-row:hover{background:#f8fafc}.sr-site{display:flex;align-items:center;gap:12px;min-width:0}.sr-site strong{font-size:13px;font-weight:550;overflow-wrap:anywhere;line-height:1.8}.sr-badge{display:inline-block;margin-left:6px;padding:2px 5px;border-radius:4px;background:#fef2f2;color:#b91c1c;font-size:10px;white-space:nowrap}.sr-meta{font-size:11px;line-height:1.8;color:var(--muted);margin:5px 0 0;overflow-wrap:anywhere}.sr-rule{display:flex;align-items:center;gap:8px}.sr-rule small{font-size:11px;color:var(--muted)}.sr-switch{display:flex;align-items:center;flex-shrink:0;width:34px;height:21px;border:0;border-radius:20px;padding:3px;background:#dfe5ee;cursor:pointer}.sr-switch[data-state=checked]{background:#64748b}.sr-switch:disabled{opacity:.45;cursor:default}.sr-thumb{width:15px;height:15px;background:#fff;border-radius:50%;transition:transform .15s;box-shadow:0 1px 2px #0002}.sr-thumb[data-state=checked]{transform:translateX(13px)}.sr-icon{display:inline-flex;align-items:center;justify-content:center;width:36px;height:36px;background:none;border:0;border-radius:7px;color:inherit;cursor:pointer}.sr-icon:hover{background:#eef2f6}.sr-icon svg{width:18px;height:18px}.sr-footer{display:flex;justify-content:space-between;gap:12px;padding:16px 26px;font-size:11px;color:var(--muted)}.sr-empty{padding:40px 24px;text-align:center;color:var(--muted);font-size:13px}.sr-empty p{margin:0 0 18px}.sr-error{font-size:13px;color:#b91c1c;margin:12px 24px;line-height:1.8}.sr-link{text-decoration:underline}.sr-mobile-label{display:none}.sr-menu,.sr-select{z-index:100;padding:5px;background:#fff;color:#0f172a;border:1px solid #e2e8f0;border-radius:9px;box-shadow:0 8px 24px #0f172a14;max-height:var(--reka-select-content-available-height);overflow:auto;min-width:150px;font-family:var(--font-family)}.sr-option{padding:11px 12px;border-radius:5px;font-size:13px;cursor:pointer;outline:none}.sr-option[data-highlighted],.sr-option[data-state=checked]{background:#eef2f6}.sr-danger{color:#b91c1c}.sr-overlay{position:fixed;inset:0;z-index:80;background:#0f172a55}.sr-dialog{position:fixed;z-index:81;top:50%;left:50%;transform:translate(-50%,-50%);width:min(480px,calc(100vw - 32px));max-height:90dvh;overflow:auto;background:#fff;color:#0f172a;border:1px solid #e2e8f0;border-radius:16px;font-family:var(--font-family);box-shadow:0 18px 60px #0f172a26}.sr-dialog header{display:flex;align-items:center;justify-content:space-between;padding:23px 26px 8px}.sr-dialog h2{font-size:20px;line-height:1.6;margin:0;font-weight:600}.sr-body{padding:24px 26px}.sr-field{display:grid;gap:10px;font-size:13px;font-weight:550;margin-bottom:22px}.sr-field input{width:100%;border:1px solid #e2e8f0;border-radius:8px;padding:12px;font:inherit;color:inherit}.sr-field small{font-size:11px;font-weight:400;color:#64748b;line-height:1.8}.sr-edit-rule{display:flex;justify-content:space-between;align-items:center;gap:12px;border-top:1px solid #eef2f6;padding:14px 0;font-size:13px}.sr-edit-rule .sr-button{min-width:155px}.sr-disable{border-top:1px solid #e2e8f0;margin-top:12px;padding-top:20px}.sr-disable label{display:flex;align-items:center;gap:9px;font-size:13px}.sr-disable input{width:16px;height:16px;accent-color:#0f172a}.sr-disable p,.sr-confirm-hint{font-size:12px;color:#64748b;line-height:1.9;margin:10px 0 0}.sr-dialog-actions{display:flex;justify-content:flex-end;gap:9px;padding:17px 26px;border-top:1px solid #e2e8f0;background:#f8fafc}.sr-dialog-actions .sr-button{min-width:72px}.sr-dialog .sr-error{margin-inline:0}.sr-panel input:focus-visible,.sr-panel button:focus-visible,.sr-dialog input:focus-visible,.sr-dialog button:focus-visible,.sr-button:focus-visible,.sr-icon:focus-visible,.sr-scroll:focus-visible{outline:2px solid #0f172a;outline-offset:3px}
@media(max-width:1050px){.sr-grid{grid-template-columns:minmax(140px,1.6fr) repeat(3,minmax(72px,1fr)) 34px;gap:8px;padding-inline:20px}.sr-rule{gap:5px}.sr-filters{gap:7px}}
@media(max-width:700px){.sr-tabs{padding-inline:18px;gap:23px}.sr-toolbar{padding:18px}.sr-search{max-width:none;flex-basis:100%}.sr-filters{width:100%}.sr-button{min-height:44px}.sr-head{display:none}.sr-row{display:grid;grid-template-columns:minmax(0,1fr) 40px;gap:0;padding:18px;border-top:1px solid #e2e8f0;border-bottom:0}.sr-site{grid-column:1;grid-row:1;margin-bottom:14px}.sr-site strong{font-size:14px}.sr-row>.sr-icon{grid-column:2;grid-row:1;align-self:start}.sr-rule{grid-column:1 / -1;min-height:44px;gap:9px}.sr-mobile-label{display:block;margin-right:auto;font-size:13px}.sr-rule small{min-width:28px}.sr-footer{padding-inline:18px;font-size:10px}.sr-dialog{max-height:94dvh}.sr-dialog header,.sr-body,.sr-dialog-actions{padding-inline:20px}.sr-field input{font-size:16px}.sr-icon{width:40px;height:40px}}
@media(prefers-reduced-motion:reduce){.sr-thumb{transition:none}}
.sr-scroll{max-height:80vh;max-height:80dvh;overflow:auto;scrollbar-gutter:stable;border-radius:0}.sr-head{position:sticky;top:0;z-index:1}.sr-menu,.sr-select{background-color:#fff;opacity:1;isolation:isolate;pointer-events:auto}.sr-select{min-width:var(--reka-select-trigger-width);max-height:min(320px,var(--reka-select-content-available-height,320px))}.sr-menu{max-height:var(--reka-dropdown-menu-content-available-height,80vh);overflow:auto}.sr-option:focus-visible{outline:2px solid #0f172a;outline-offset:-2px}
</style>
