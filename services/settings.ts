/**
 * 设置项
 * 1. 站点规则
 * 2. 翻译语言
 * 3. 显示模式
 * 4. 大模型配置
 */
import { parse } from 'tldts';
import { storage } from 'wxt/utils/storage';
import { isDisplayMode, type DisplayMode, type SiteRuleKey, type SiteRules, type TranslationLanguageField, type TranslationLanguageSettings } from '@/shared/settings.types';
import { isTranslationLanguage, resolveTranslationTarget, type SourceLanguageCode, type TranslationLanguageCode } from '@/shared/languages';

export const builtinProviderIds = ['deepseek', 'openai', 'zhipu', 'qwen', 'kimi'] as const;
export type BuiltinModelProviderId = typeof builtinProviderIds[number];
export const modelProviderIds = [...builtinProviderIds, 'custom'] as const;
export type ModelProviderId = typeof modelProviderIds[number];

export function isModelProviderId(value: unknown): value is ModelProviderId {
  return typeof value === 'string' && modelProviderIds.some(id => id === value);
}

export const defaultSiteRules: Readonly<SiteRules> = Object.freeze({
  autoTranslate: false,
  floating: false,
  selection: true,
  paragraph: true,
});

function siteRuleStorageKey(hostname: string, rule: SiteRuleKey): `local:${string}` {
  // 各开关独立保存，避免不同窗口修改不同开关时相互覆盖
  return `local:siteRules:${hostname}:${rule}`;
}

async function readSiteRule(hostname: string, rule: SiteRuleKey): Promise<boolean> {
  const value = await storage.getItem<unknown>(siteRuleStorageKey(hostname, rule));
  return typeof value === 'boolean' ? value : defaultSiteRules[rule];
}

export async function getSiteRules(hostname: string): Promise<SiteRules> {
  const [autoTranslate, floating, selection, paragraph] = await Promise.all([
    readSiteRule(hostname, 'autoTranslate'),
    readSiteRule(hostname, 'floating'),
    readSiteRule(hostname, 'selection'),
    readSiteRule(hostname, 'paragraph'),
  ]);
  return { autoTranslate, floating, selection, paragraph };
}

export function getSiteParagraphTranslation(hostname: string): Promise<boolean> {
  return readSiteRule(hostname, 'paragraph');
}

export function getSiteAutoTranslate(hostname: string): Promise<boolean> {
  return readSiteRule(hostname, 'autoTranslate');
}

export async function saveSiteRule(hostname: string, rule: SiteRuleKey, value: boolean): Promise<void> {
  await storage.setItem(siteRuleStorageKey(hostname, rule), value);
}

const siteDisabledKey = (hostname: string) => `local:siteRules:${hostname}:disabled` as const;

function siteDisabledHosts(url: string): [string, ...string[]] {
  const hostname = new URL(url).hostname.replace(/\.$/u, '');
  if (parse(hostname).isIp) return [hostname];

  const parents = hostname.split('.').slice(1);
  return [hostname, ...parents.map((_, index) => parents.slice(index).join('.'))];
}

export async function getSiteDisabledHosts(url: string): Promise<string[]> {
  const hosts = siteDisabledHosts(url);
  const rules = await storage.getItems(hosts.map(siteDisabledKey));
  return hosts.filter((_, index) => rules[index]?.value === true);
}

export async function isSiteDisabled(url: string): Promise<boolean> {
  return (await getSiteDisabledHosts(url)).length > 0;
}

export function setSiteDisabled(url: string, disabled: boolean): Promise<void> {
  const hosts = siteDisabledHosts(url);
  if (disabled) return storage.setItem(siteDisabledKey(hosts[0]), true);

  return storage.removeItems(hosts.map(siteDisabledKey));
}

export function getChangedSiteDisabledHosts(changes: Record<string, unknown>): string[] {
  return Object.keys(changes).flatMap(key => {
    const match = /^siteRules:(.+):disabled$/u.exec(key);
    return match?.[1] ? [match[1]] : [];
  });
}

export function hasSiteDisabledChange(url: string, hosts: string[]): boolean {
  return siteDisabledHosts(url).some(host => hosts.includes(host));
}

function sanitizeRecentLanguages(value: unknown): TranslationLanguageCode[] {
  return Array.isArray(value) ? [...new Set(value.filter(isTranslationLanguage))].slice(0, 5) : [];
}

export async function getTranslationLanguageSettings(browserLanguage: string): Promise<TranslationLanguageSettings> {
  const [source, target, recentSource, recentTarget] = await Promise.all([
    storage.getItem<unknown>('local:translation:source'),
    storage.getItem<unknown>('local:translation:target'),
    storage.getItem<unknown>('local:translation:recentSource'),
    storage.getItem<unknown>('local:translation:recentTarget'),
  ]);
  const resolvedTarget = isTranslationLanguage(target) ? target : resolveTranslationTarget(browserLanguage);
  // 首次初始化后不再跟随浏览器变化
  if (!isTranslationLanguage(target)) await storage.setItem('local:translation:target', resolvedTarget);
  return {
    source: source === 'auto' || isTranslationLanguage(source) ? source : 'auto',
    target: resolvedTarget,
    recentSource: sanitizeRecentLanguages(recentSource),
    recentTarget: sanitizeRecentLanguages(recentTarget),
  };
}

export async function saveTranslationLanguage(
  field: TranslationLanguageField,
  value: SourceLanguageCode,
  previousRecent: TranslationLanguageCode[],
): Promise<TranslationLanguageCode[]> {
  if (!(isTranslationLanguage(value) || (field === 'source' && value === 'auto'))) {
    throw new Error('Unsupported translation language');
  }
  const recent = sanitizeRecentLanguages(value === 'auto' ? previousRecent : [value, ...previousRecent]);
  // 批量保存配置
  await storage.setItems([
    { key: `local:translation:${field}`, value },
    { key: `local:translation:${field === 'source' ? 'recentSource' : 'recentTarget'}`, value: recent },
  ]);
  return recent;
}

const displayModeStorageKey = 'local:translation:displayMode';

export async function getDisplayMode(): Promise<DisplayMode> {
  const value = await storage.getItem<unknown>(displayModeStorageKey);
  return isDisplayMode(value) ? value : 'bilingual';
}

export async function saveDisplayMode(value: DisplayMode): Promise<void> {
  if (!isDisplayMode(value)) throw new Error('Unsupported display mode');
  await storage.setItem(displayModeStorageKey, value);
}

export function watchDisplayMode(onChange: (mode: DisplayMode) => void) {
  return storage.watch<unknown>(displayModeStorageKey, value => {
    onChange(isDisplayMode(value) ? value : 'bilingual');
  });
}

// 大模型配置
const selectedModelProviderStorageKey = 'local:model:selectedProvider';

function modelApiKeyStorageKey(providerId: ModelProviderId): `local:${string}` {
  return `local:model:apiKey:${providerId}`;
}

export async function getSelectedModelProvider(): Promise<ModelProviderId> {
  const value = await storage.getItem<unknown>(selectedModelProviderStorageKey);
  return isModelProviderId(value) ? value : 'deepseek';
}

export async function saveSelectedModelProvider(providerId: ModelProviderId): Promise<void> {
  await storage.setItem(selectedModelProviderStorageKey, providerId);
}

export async function getModelApiKey(providerId: ModelProviderId): Promise<string> {
  const value = await storage.getItem<unknown>(modelApiKeyStorageKey(providerId));
  return typeof value === 'string' ? value : '';
}

export async function saveModelApiKey(providerId: ModelProviderId, input: string): Promise<void> {
  const apiKey = input.trim();
  if (apiKey) await storage.setItem(modelApiKeyStorageKey(providerId), apiKey);
  else await storage.removeItem(modelApiKeyStorageKey(providerId));
}

// 自定义模型配置
export interface CustomModelConfig {
  baseUrl: string;
  model: string;
}

export async function getCustomModelConfig(): Promise<CustomModelConfig> {
  const value = await storage.getItem<unknown>('local:model:custom');
  if (!value || typeof value !== 'object') return { baseUrl: '', model: '' };
  return {
    baseUrl: 'baseUrl' in value && typeof value.baseUrl === 'string' ? value.baseUrl : '',
    model: 'model' in value && typeof value.model === 'string' ? value.model : '',
  };
}

export async function saveCustomModelConfig(config: CustomModelConfig): Promise<void> {
  await storage.setItem('local:model:custom', {
    baseUrl: config.baseUrl.trim(),
    model: config.model.trim(),
  });
}
