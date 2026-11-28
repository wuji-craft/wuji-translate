<!--翻译引擎配置页-->
<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { ArrowUpRight, Check, ChevronDown, CircleHelp, Eye, EyeOff, HardDrive, Plug, X } from '@lucide/vue';
import {
  DialogClose, DialogContent, DialogDescription, DialogOverlay, DialogPortal, DialogRoot, DialogTitle, DialogTrigger,
  SelectContent, SelectIcon, SelectItem, SelectItemIndicator, SelectPortal,
  SelectRoot, SelectTrigger, SelectViewport,
} from 'reka-ui';
import { browser } from 'wxt/browser';
import { useI18n } from 'vue-i18n';
import providersRegistry from '@/data/providers.json';
import deepseekLogo from '@/assets/providers/deepseek-color.png';
import openaiLogo from '@/assets/providers/openai.png';
import zhipuLogo from '@/assets/providers/zai.png';
import qwenLogo from '@/assets/providers/qwen-color.png';
import kimiLogo from '@/assets/providers/kimi-color.png';
import {
  builtinProviderIds, getCustomModelConfig, getModelApiKey, getSelectedModelProvider, isModelProviderId,
  saveCustomModelConfig, saveModelApiKey, saveSelectedModelProvider,
  type BuiltinModelProviderId, type ModelProviderId,
} from '@/services/settings';
import {
  buildChatUrl, customModelPermissionPattern, isCustomModelConfigured, ModelRequestError, type ModelRequestErrorCode,
} from '@/services/translation/model-client';

const emit = defineEmits<{
  summaryChange: [providerId: ModelProviderId, modelName: string, configured: boolean];
}>();
const { t } = useI18n();
const providerLogos: Record<BuiltinModelProviderId, string> = {
  deepseek: deepseekLogo,
  openai: openaiLogo,
  zhipu: zhipuLogo,
  qwen: qwenLogo,
  kimi: kimiLogo,
};
const providers = computed(() => [
  ...builtinProviderIds.map(id => ({ id: id as ModelProviderId, ...providersRegistry.providers[id], logo: providerLogos[id] })),
  { id: 'custom' as const, name: '', displayName: t('modelCustomName'), helpUrl: '', logo: '' },
]);
const selectedProviderId = ref<ModelProviderId>('deepseek');
const keyDraft = ref('');
const baseUrlDraft = ref('');
const modelDraft = ref('');
const configured = ref(false);
const showKey = ref(false);
const addressHelpOpen = ref(false);
const switching = ref(false);
const loadState = ref<'loading' | 'ready' | 'error'>('loading');
const saveState = ref<'idle' | 'dirty' | 'saving' | 'saved' | 'error'>('idle');
const testState = ref<'idle' | 'testing' | 'success' | ModelRequestErrorCode>('idle');
const testDurationMs = ref<number | null>(null);
let activeTestId: string | null = null;
let pendingSave: Promise<boolean> | null = null;

const isCustom = computed(() => selectedProviderId.value === 'custom');
const selectedProvider = computed(() => providers.value.find(provider => provider.id === selectedProviderId.value) ?? providers.value[0]!);
const customDraft = computed(() => ({ baseUrl: baseUrlDraft.value, model: modelDraft.value }));
const draftConfigured = computed(() => isCustom.value ? isCustomModelConfigured(customDraft.value) : Boolean(keyDraft.value.trim()));
const controlsDisabled = computed(() => switching.value || saveState.value === 'saving' || testState.value === 'testing');
const customAddressError = computed(() => {
  if (!isCustom.value || !baseUrlDraft.value.trim()) return '';
  try {
    buildChatUrl(baseUrlDraft.value);
  } catch (error) {
    if (error instanceof ModelRequestError && error.code === 'https-required') return 'modelTestError_https_required';
  }
  return '';
});
const saveMessageKey = computed(() => {
  if (saveState.value === 'saving') return 'modelSaving';
  if (saveState.value === 'error') return 'modelSaveFailed';
  if (customAddressError.value) return customAddressError.value;
  if (saveState.value === 'dirty') return 'modelUnsaved';
  return configured.value ? 'modelSaved' : isCustom.value ? 'modelCustomMissing' : 'modelKeyMissing';
});
const testResultKey = computed(() => testState.value === 'idle' || testState.value === 'testing'
  ? ''
  : testState.value === 'success' ? 'modelTestSuccess'
    : isCustom.value && testState.value === 'permission' ? 'modelCustomPermissionError'
      : `modelTestError_${testState.value.replace('-', '_')}`);
const testResultText = computed(() => testResultKey.value
  ? t(testResultKey.value, { duration: testDurationMs.value ?? 0 })
  : '');

function addressExampleParts(value: string): string[] {
  return value.split(/(?=\/chat\/completions$)/);
}

function updateSummary() {
  const name = isCustom.value && modelDraft.value.trim()
    ? `${t('modelCustomShort')} · ${modelDraft.value.trim()}`
    : selectedProvider.value.displayName;
  emit('summaryChange', selectedProviderId.value, name, configured.value);
}

async function loadSettings() {
  loadState.value = 'loading';
  saveState.value = 'idle';
  try {
    selectedProviderId.value = await getSelectedModelProvider();
    keyDraft.value = await getModelApiKey(selectedProviderId.value);
    if (isCustom.value) {
      const custom = await getCustomModelConfig();
      baseUrlDraft.value = custom.baseUrl;
      modelDraft.value = custom.model;
    }
    configured.value = draftConfigured.value;
    loadState.value = 'ready';
    updateSummary();
  } catch {
    loadState.value = 'error';
  }
}

function cancelTest() {
  if (activeTestId) {
    void browser.runtime.sendMessage({ type: 'model:cancel-test', requestId: activeTestId }).catch(() => undefined);
  }
  activeTestId = null;
  testState.value = 'idle';
  testDurationMs.value = null;
}

function editField(field: 'key' | 'baseUrl' | 'model', event: Event) {
  cancelTest();
  const value = (event.target as HTMLInputElement).value;
  if (field === 'key') keyDraft.value = value;
  else if (field === 'baseUrl') baseUrlDraft.value = value;
  else modelDraft.value = value;
  saveState.value = 'dirty';
}

async function saveCurrentConfig(): Promise<boolean> {
  if (pendingSave) return pendingSave;
  if (loadState.value !== 'ready') return false;
  if (saveState.value !== 'dirty' && saveState.value !== 'error') return true;
  saveState.value = 'saving';
  pendingSave = (async () => {
    try {
      keyDraft.value = keyDraft.value.trim();
      if (isCustom.value) {
        baseUrlDraft.value = baseUrlDraft.value.trim();
        modelDraft.value = modelDraft.value.trim();
        await saveCustomModelConfig(customDraft.value);
      }
      await saveModelApiKey(selectedProviderId.value, keyDraft.value);
      configured.value = draftConfigured.value;
      saveState.value = 'saved';
      updateSummary();
      return true;
    } catch {
      saveState.value = 'error';
      return false;
    }
  })();
  try {
    return await pendingSave;
  } finally {
    pendingSave = null;
  }
}

async function selectProvider(value: unknown) {
  if (!isModelProviderId(value) || value === selectedProviderId.value || switching.value) return;
  cancelTest();
  switching.value = true;
  try {
    if (!(await saveCurrentConfig())) return;
    const apiKey = await getModelApiKey(value);
    const custom = value === 'custom' ? await getCustomModelConfig() : { baseUrl: '', model: '' };
    await saveSelectedModelProvider(value);
    selectedProviderId.value = value;
    keyDraft.value = apiKey;
    baseUrlDraft.value = custom.baseUrl;
    modelDraft.value = custom.model;
    configured.value = draftConfigured.value;
    showKey.value = false;
    saveState.value = 'idle';
    updateSummary();
  } catch {
    saveState.value = 'error';
  } finally {
    switching.value = false;
  }
}

async function testConnection() {
  if (!draftConfigured.value || switching.value || testState.value === 'testing') return;
  cancelTest();
  const requestId = crypto.randomUUID();
  activeTestId = requestId;
  testState.value = 'testing';
  try {
    // 自定义权限先于异步保存
    const permissionTask = isCustom.value
      ? browser.permissions.request({ origins: [customModelPermissionPattern(baseUrlDraft.value)] }).catch(() => false)
      : null;
    if (permissionTask && !(await permissionTask)) {
      if (activeTestId === requestId) testState.value = 'permission';
      return;
    }
    if (activeTestId !== requestId) return;
    if (!(await saveCurrentConfig()) || activeTestId !== requestId) {
      if (activeTestId === requestId) testState.value = 'idle';
      return;
    }
    const result = await browser.runtime.sendMessage({
      type: 'model:test',
      requestId,
      providerId: selectedProviderId.value,
    }) as { ok: true; durationMs: number } | { ok: false; error: ModelRequestErrorCode };
    if (activeTestId !== requestId) return;
    testState.value = result.ok ? 'success' : result.error;
    testDurationMs.value = result.ok ? result.durationMs : null;
  } catch {
    if (activeTestId === requestId) testState.value = 'network';
  } finally {
    if (activeTestId === requestId) activeTestId = null;
  }
}

async function saveBeforeLeave(): Promise<boolean> {
  cancelTest();
  return saveCurrentConfig();
}

defineExpose({ saveBeforeLeave });
onMounted(loadSettings);
onBeforeUnmount(cancelTest);
</script>

<template>
  <main class="popup-content model-settings" :class="{ 'is-help-open': addressHelpOpen }" aria-labelledby="popup-title">
    <div v-if="loadState === 'loading'" class="model-load-state" role="status">{{ t('modelLoading') }}</div>
    <div v-else-if="loadState === 'error'" class="model-load-state" role="alert">
      <p>{{ t('modelLoadFailed') }}</p>
      <button type="button" class="button-secondary" @click="loadSettings">{{ t('retry') }}</button>
    </div>
    <template v-else>
      <label id="model-provider-label" class="model-field-label">{{ t('modelProviderLabel') }}</label>
      <SelectRoot :model-value="selectedProviderId" :disabled="controlsDisabled" @update:model-value="selectProvider">
        <SelectTrigger class="model-select-trigger" aria-labelledby="model-provider-label">
          <span class="model-option-copy">
            <span class="provider-logo" :class="{ 'is-custom': isCustom }"><Plug v-if="isCustom" class="popup-icon" aria-hidden="true" /><img v-else :src="selectedProvider.logo" alt="" /></span>
            <span>{{ selectedProvider.displayName }}</span>
          </span>
          <SelectIcon><ChevronDown class="popup-icon" aria-hidden="true" /></SelectIcon>
        </SelectTrigger>
        <SelectPortal>
          <SelectContent class="model-select-content" position="popper" align="start" :side-offset="6" :collision-padding="12">
            <SelectViewport class="model-select-viewport">
              <SelectItem v-for="provider in providers" :key="provider.id" :value="provider.id" class="model-select-item">
                <span class="model-option-copy">
                  <span class="provider-logo" :class="{ 'is-custom': provider.id === 'custom' }"><Plug v-if="provider.id === 'custom'" class="popup-icon" aria-hidden="true" /><img v-else :src="provider.logo" alt="" /></span>
                  <span>{{ provider.displayName }}</span>
                </span>
                <SelectItemIndicator class="model-select-indicator"><Check class="popup-icon" aria-hidden="true" /></SelectItemIndicator>
              </SelectItem>
            </SelectViewport>
          </SelectContent>
        </SelectPortal>
      </SelectRoot>

      <template v-if="isCustom">
        <div class="model-custom-heading">
          <label for="model-base-url" class="model-field-label">{{ t('modelBaseUrlLabel') }}</label>
          <DialogRoot v-model:open="addressHelpOpen">
            <DialogTrigger class="model-help-button" :aria-label="t('modelAddressHelpTitle')">
              <CircleHelp class="popup-icon" aria-hidden="true" />
            </DialogTrigger>
            <DialogPortal>
              <DialogOverlay class="model-address-help-overlay" />
              <DialogContent class="model-address-help">
                <div class="model-address-help-heading">
                  <DialogTitle as="h2">{{ t('modelAddressHelpTitle') }}</DialogTitle>
                  <DialogClose class="model-help-button" :aria-label="t('modelAddressHelpClose')"><X class="popup-icon" aria-hidden="true" /></DialogClose>
                </div>
                <div class="model-address-help-body">
                  <DialogDescription>{{ t('modelAddressHelpIntro') }}</DialogDescription>
                  <h3>{{ t('modelAddressHelpBase') }}</h3>
                  <code><template v-for="(part, index) in addressExampleParts(t('modelAddressExampleBase'))" :key="index"><wbr v-if="index" />{{ part }}</template></code>
                  <p>{{ t('modelAddressHelpAppend') }}</p>
                  <code><template v-for="(part, index) in addressExampleParts(t('modelAddressExampleExpanded'))" :key="index"><wbr v-if="index" />{{ part }}</template></code>
                  <h3>{{ t('modelAddressHelpFull') }}</h3>
                  <code><template v-for="(part, index) in addressExampleParts(t('modelAddressExampleFull'))" :key="index"><wbr v-if="index" />{{ part }}</template></code>
                  <p>{{ t('modelAddressHelpKeep') }}</p>
                  <p class="model-address-help-note">{{ t('modelAddressHelpVersion') }}</p>
                </div>
              </DialogContent>
            </DialogPortal>
          </DialogRoot>
        </div>
        <input id="model-base-url" class="model-custom-input" type="url" :value="baseUrlDraft" :placeholder="t('modelBaseUrlPlaceholder')" autocomplete="off" autocapitalize="none" spellcheck="false" aria-describedby="model-base-url-hint model-save-state" :aria-invalid="Boolean(customAddressError)" :disabled="controlsDisabled" @input="editField('baseUrl', $event)" @blur="saveCurrentConfig" />
        <p id="model-base-url-hint" class="model-field-hint">{{ t('modelBaseUrlHint') }}</p>
        <label for="model-custom-id" class="model-field-label model-custom-label">{{ t('modelIdLabel') }}</label>
        <input id="model-custom-id" class="model-custom-input" :value="modelDraft" :placeholder="t('modelIdPlaceholder')" autocomplete="off" autocapitalize="none" spellcheck="false" :disabled="controlsDisabled" @input="editField('model', $event)" @blur="saveCurrentConfig" />
      </template>

      <div class="model-key-heading">
        <label for="model-api-key" class="model-field-label">{{ isCustom ? t('modelCustomKeyLabel') : `${selectedProvider.name} API Key` }}</label>
        <a v-if="!isCustom" :href="selectedProvider.helpUrl" target="_blank" rel="noopener noreferrer" :aria-label="`${t('modelGetKey')} · ${selectedProvider.name}`">
          {{ t('modelGetKey') }}<ArrowUpRight aria-hidden="true" />
        </a>
      </div>
      <div class="model-key-input">
        <input
          id="model-api-key"
          :type="showKey ? 'text' : 'password'"
          :value="keyDraft"
          :placeholder="t(isCustom ? 'modelCustomKeyPlaceholder' : 'modelKeyPlaceholder')"
          autocomplete="off"
          autocapitalize="none"
          spellcheck="false"
          aria-describedby="model-privacy model-save-state"
          :disabled="controlsDisabled"
          @input="editField('key', $event)"
          @blur="saveCurrentConfig"
        />
        <button type="button" :aria-label="t(showKey ? 'modelHideKey' : 'modelShowKey')" :aria-pressed="showKey" @click="showKey = !showKey">
          <EyeOff v-if="showKey" class="popup-icon" aria-hidden="true" />
          <Eye v-else class="popup-icon" aria-hidden="true" />
        </button>
      </div>
      <p id="model-privacy" class="model-privacy"><HardDrive aria-hidden="true" />{{ t('modelPrivacy') }}</p>
      <p id="model-save-state" class="model-save-state" :class="{ 'is-error': saveState === 'error' || customAddressError }" :role="saveState === 'error' || customAddressError ? 'alert' : 'status'">
        {{ t(saveMessageKey) }}
      </p>
    </template>
  </main>

  <footer v-if="loadState === 'ready'" class="popup-footer model-test-footer">
    <p v-if="testState === 'testing'" class="model-test-result" role="status">{{ t('modelTesting') }}</p>
    <p v-else-if="testResultKey" class="model-test-result" :class="{ 'is-success': testState === 'success', 'is-error': testState !== 'success' }" :role="testState === 'success' ? 'status' : 'alert'">{{ testResultText }}</p>
    <p id="model-test-cost" class="model-test-cost">{{ t('modelTestCost') }}</p>
    <button type="button" class="button-secondary model-test-button" aria-describedby="model-test-cost" :disabled="!draftConfigured || switching || testState === 'testing'" @click="testConnection">
      {{ t(testState === 'testing' ? 'modelTestingButton' : 'modelTestButton') }}
    </button>
  </footer>
</template>
