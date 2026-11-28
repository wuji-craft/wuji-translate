import { isTranslationLanguage, type SourceLanguageCode, type TranslationLanguageCode } from './languages';

export const inputTranslationPort = 'input-translation-preview';
export const inputTranslationLimit = 500;
export const inputTranslationWebPort = 'input-translation-web';
export const inputTranslationSettingsMessage = 'input-translation:settings';
export const inputTranslationRefresh = 'input-translation:refresh';
export const inputTranslationFocus = 'input-translation:focus';

export type InputTranslationTrigger =
  | { type: 'triple-space' }
  | { type: 'combination'; code: string; ctrl: boolean; alt: boolean; shift: boolean; meta: boolean };

export interface InputTranslationSettings {
  enabled: boolean;
  source: SourceLanguageCode;
  target: TranslationLanguageCode;
  recentSource: TranslationLanguageCode[];
  recentTarget: TranslationLanguageCode[];
  trigger: InputTranslationTrigger;
}

export interface InputTranslationRequest {
  text: string;
  source: SourceLanguageCode;
  target: TranslationLanguageCode;
}

export type InputTranslationEvent = { ok: true; translation: string } | { ok: false; error?: 'too-long' | 'cancelled' };

export function isInputTranslationTrigger(value: unknown): value is InputTranslationTrigger {
  if (!value || typeof value !== 'object' || !('type' in value)) return false;
  if (value.type === 'triple-space') return true;
  if (value.type !== 'combination' || !('code' in value) || typeof value.code !== 'string'
    || !/^(Key[A-Z]|Digit[0-9]|Space)$/.test(value.code)) return false;
  const trigger = value as Record<string, unknown>;
  return ['ctrl', 'alt', 'shift', 'meta'].every(key => typeof trigger[key] === 'boolean')
    && (trigger.ctrl === true || trigger.alt === true || trigger.meta === true);
}

export function isInputTranslationRequest(value: unknown): value is InputTranslationRequest {
  if (!value || typeof value !== 'object') return false;
  const request = value as Partial<InputTranslationRequest>;
  return typeof request.text === 'string' && !!request.text.trim() && request.text.length <= inputTranslationLimit
    && (request.source === 'auto' || isTranslationLanguage(request.source)) && isTranslationLanguage(request.target);
}

export function captureInputTranslationTrigger(event: KeyboardEvent, isMac: boolean): InputTranslationTrigger | null {
  if (event.isComposing || event.keyCode === 229 || event.repeat
    || !(event.ctrlKey || event.altKey || (isMac && event.metaKey))
    || (!isMac && event.metaKey) || !/^(Key[A-Z]|Digit[0-9])$/.test(event.code)) return null;
  return { type: 'combination', code: event.code, ctrl: event.ctrlKey, alt: event.altKey,
    shift: event.shiftKey, meta: event.metaKey };
}

export function formatInputTranslationTrigger(trigger: InputTranslationTrigger, isMac: boolean, spaceLabel: string): string {
  if (trigger.type === 'triple-space') return spaceLabel;
  return [trigger.ctrl && (isMac ? '⌃' : 'Ctrl'), trigger.alt && (isMac ? '⌥' : 'Alt'),
    trigger.shift && (isMac ? '⇧' : 'Shift'), trigger.meta && (isMac ? '⌘' : 'Win'),
    trigger.code === 'Space' ? spaceLabel : trigger.code.replace(/Key|Digit/, '')].filter(Boolean).join('+');
}
