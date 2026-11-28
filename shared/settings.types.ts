/**
 * 设置数据的格式说明，供弹窗、设置界面和存储代码共用
 * 限定开关值、语言选项和显示模式
 * 这里只定义格式，实际读取和保存由 services/settings.ts 负责
 */
import type { SourceLanguageCode, TranslationLanguageCode } from '@/shared/languages';

export interface SiteRules {
  autoTranslate: boolean;
  floating: boolean;
  selection: boolean;
  paragraph: boolean;
}

export type SiteRuleKey = keyof SiteRules;
export type TranslationLanguageField = 'source' | 'target';

export interface TranslationLanguageSettings {
  source: SourceLanguageCode;
  target: TranslationLanguageCode;
  recentSource: TranslationLanguageCode[];
  recentTarget: TranslationLanguageCode[];
}

export type DisplayMode = 'bilingual' | 'translation-only';

export function isDisplayMode(value: unknown): value is DisplayMode {
  return value === 'bilingual' || value === 'translation-only';
}
