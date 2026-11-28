/** 翻译语言目录*/
export const translationLanguageCodes = [
  'af', 'am', 'ar', 'as', 'az', 'be', 'ber-Latn', 'ber-Tfng',
  'bg', 'bn', 'bo', 'bs', 'ca', 'ceb', 'ckb', 'co',
  'cs', 'cy', 'da', 'de', 'el', 'en', 'eo', 'es',
  'et', 'eu', 'fa', 'fi', 'fil', 'fj', 'fr', 'fy',
  'ga', 'gd', 'gl', 'gu', 'ha', 'haw', 'he', 'hi',
  'hmn', 'hr', 'ht', 'hu', 'hy', 'id', 'ig', 'is',
  'it', 'ja', 'jv', 'ka', 'kk', 'km', 'kn', 'ko',
  'ku', 'ky', 'la', 'lb', 'lo', 'lt', 'lv', 'lzh',
  'mg', 'mi', 'mk', 'ml', 'mn', 'mn-Mong', 'mr', 'ms',
  'mt', 'mww', 'my', 'ne', 'nl', 'no', 'ny', 'or',
  'otq', 'pa', 'pl', 'ps', 'pt', 'pt-BR', 'ro', 'ru',
  'sa', 'sd', 'si', 'sk', 'sl', 'sm', 'sn', 'so',
  'sq', 'sr', 'sr-Cyrl', 'sr-Latn', 'st', 'su', 'sv', 'sw',
  'ta', 'te', 'tg', 'th', 'ti', 'tlh', 'to', 'tr',
  'ty', 'ug', 'uk', 'ur', 'ur-Latn', 'uz', 'vi', 'xh',
  'yi', 'yo', 'yua', 'yue', 'zh-CN', 'zh-HK', 'zh-TW', 'zu',
] as const;

export type TranslationLanguageCode = (typeof translationLanguageCodes)[number];
export type SourceLanguageCode = 'auto' | TranslationLanguageCode;

export function isTranslationLanguage(value: unknown): value is TranslationLanguageCode {
  return typeof value === 'string' && translationLanguageCodes.some(code => code === value);
}

export function translationLanguageKey(code: SourceLanguageCode): string {
  return code === 'auto' ? 'translationAutoDetect' : `translationLanguage_${code.replaceAll('-', '_')}`;
}

export function normalizeLanguageSearch(value: string): string {
  return value.normalize('NFKD').replace(/\p{M}/gu, '').trim().toLowerCase().replaceAll('_', '-');
}

export function resolveTranslationTarget(browserLanguage: string): TranslationLanguageCode {
  try {
    const locale = new Intl.Locale(browserLanguage.replaceAll('_', '-'));
    const exact = translationLanguageCodes.find(code => code.toLowerCase() === locale.baseName.toLowerCase());
    if (exact) return exact;
    if (locale.language === 'zh') {
      if (locale.region === 'HK') return 'zh-HK';
      return locale.script === 'Hant' || ['TW', 'MO'].includes(locale.region ?? '') ? 'zh-TW' : 'zh-CN';
    }
    if (isTranslationLanguage(locale.language)) return locale.language;
  } catch {
    // 无法匹配时回退英文
  }
  return 'en';
}

export function formatAutoDetectedLanguage(
  detectedLanguage: string | null,
  loading: boolean,
  translate: (key: string) => string,
  pageLoading = false,
): string {
  const automatic = translate('translationAutoDetect');
  if (pageLoading) return translate('languageDetectionPageLoading');
  if (loading) return `${automatic} (${translate('languageDetectionLoading')})`;
  if (!detectedLanguage) return automatic;
  let label = detectedLanguage;
  if (detectedLanguage === 'zh') {
    label = translate('detectedChinese');
  } else if (isTranslationLanguage(detectedLanguage)) {
    label = translate(translationLanguageKey(detectedLanguage));
  } else {
    try {
      const base = new Intl.Locale(detectedLanguage).language;
      if (base === 'zh') label = translate('detectedChinese');
      else if (isTranslationLanguage(base)) label = translate(translationLanguageKey(base));
    } catch {
      // 保留无法映射的代码
    }
  }
  return `${automatic} (${label})`;
}
