import { ref, watchEffect } from 'vue';
import { createI18n } from 'vue-i18n';
import { browser } from 'wxt/browser';
import { storage } from 'wxt/utils/storage';
import { loadLocaleResources, type LocaleResources } from './resources';

// 语言资源注册表
export const languages = [
  { code: 'en', labelKey: 'languageEnglish', resourcePath: '/_locales/en/messages.json' },
  { code: 'zh-CN', labelKey: 'languageChinese', resourcePath: '/_locales/zh_CN/messages.json' },
] as const;

type Locale = (typeof languages)[number]['code'];
export type LanguagePreference = 'system' | Locale;
const languageSetting = storage.defineItem<LanguagePreference>('local:interfaceLanguage', {
  fallback: 'system',
});
export const languagePreference = ref<LanguagePreference>('system');

function isPreference(value: unknown): value is LanguagePreference {
  return value === 'system' || languages.some((language) => language.code === value);
}

function resolveLocale(preference: LanguagePreference): Locale {
  if (preference !== 'system') return preference;
  const browserLocale = browser.i18n.getUILanguage().toLowerCase().replaceAll('_', '-');
  const exact = languages.find((language) => language.code.toLowerCase() === browserLocale);
  const base = languages.find((language) => language.code.split('-')[0] === browserLocale.split('-')[0]);
  return (exact ?? base)?.code ?? 'en';
}

// 挂载前填充文案
export const i18n = createI18n({
  legacy: false,
  locale: resolveLocale('system'),
  fallbackLocale: 'en',
  messages: {} as Record<Locale, Record<string, string>>,
});

async function loadMessages() {
  registerMessages(await loadLocaleResources());
}

function registerMessages(resources: LocaleResources) {
  for (const { code } of languages) {
    i18n.global.setLocaleMessage(code, Object.fromEntries(
      Object.entries(resources[code]).map(([key, value]) => [key, value.message]),
    ));
  }
}

function applyPreference(value: unknown) {
  languagePreference.value = isPreference(value) ? value : 'system';
  i18n.global.locale.value = resolveLocale(languagePreference.value);
}

// 网页内独立初始化
export function initializeContentI18n(preference: unknown, resources?: LocaleResources) {
  if (resources) registerMessages(resources);
  applyPreference(preference);
}

export async function initializeI18n() {
  await loadMessages();
  // 读取失败时跟随浏览器
  try {
    applyPreference(await languageSetting.getValue());
  } catch (error) {
    console.error('Failed to read interface language', error);
  }
  const unwatch = languageSetting.watch(applyPreference);
  window.addEventListener('pagehide', unwatch, { once: true });
  watchEffect(() => {
    document.documentElement.lang = i18n.global.locale.value;
    document.title = i18n.global.t('extName');
  });
}

export async function setLanguagePreference(value: LanguagePreference) {
  if (!isPreference(value)) throw new Error('Unsupported interface language');
  await languageSetting.setValue(value);
  applyPreference(value);
}
