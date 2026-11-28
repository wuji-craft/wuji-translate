import { storage } from 'wxt/utils/storage';
import { isTranslationLanguage, type SourceLanguageCode, type TranslationLanguageCode } from '@/shared/languages';
import { isInputTranslationTrigger, type InputTranslationSettings } from '@/shared/input-translation';
import type { TranslationLanguageField } from '@/shared/settings.types';

const key = (field: keyof InputTranslationSettings) => `local:inputTranslation:${field}` as const;
function recentLanguages(value: unknown): TranslationLanguageCode[] {
  return Array.isArray(value) ? [...new Set(value.filter(isTranslationLanguage))].slice(0, 5) : [];
}

export async function getInputTranslationSettings(): Promise<InputTranslationSettings> {
  const [enabled, source, target, recentSource, recentTarget, trigger] = await Promise.all(
    (['enabled', 'source', 'target', 'recentSource', 'recentTarget', 'trigger'] as const)
      .map(field => storage.getItem<unknown>(key(field))),
  );
  return {
    enabled: typeof enabled === 'boolean' ? enabled : true,
    source: source === 'auto' || isTranslationLanguage(source) ? source : 'auto',
    target: isTranslationLanguage(target) ? target : 'en',
    recentSource: recentLanguages(recentSource),
    recentTarget: recentLanguages(recentTarget),
    trigger: isInputTranslationTrigger(trigger) ? trigger : { type: 'triple-space' },
  };
}

export function saveInputTranslationEnabled(enabled: boolean): Promise<void> {
  return storage.setItem(key('enabled'), enabled);
}

export async function saveInputTranslationLanguage(field: TranslationLanguageField, value: SourceLanguageCode): Promise<void> {
  if (!isTranslationLanguage(value) && !(field === 'source' && value === 'auto')) throw new Error('Unsupported input language');
  const recentField = field === 'source' ? 'recentSource' : 'recentTarget';
  const previous = recentLanguages(await storage.getItem<unknown>(key(recentField)));
  await storage.setItems([
    { key: key(field), value },
    { key: key(recentField), value: value === 'auto' ? previous : recentLanguages([value, ...previous]) },
  ]);
}

export function saveInputTranslationTrigger(trigger: InputTranslationSettings['trigger']): Promise<void> {
  if (!isInputTranslationTrigger(trigger) || (trigger.type === 'combination'
    && !/^(Key[A-Z]|Digit[0-9])$/.test(trigger.code))) throw new Error('Unsupported input shortcut');
  return storage.setItem(key('trigger'), trigger);
}
