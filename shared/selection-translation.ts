import { isTranslationLanguage, type TranslationLanguageCode } from '@/shared/languages';
import {
  GLOSSARY_NAME_LIMIT,
  GLOSSARY_SOURCE_LIMIT,
  GLOSSARY_TARGET_LIMIT,
  MATCHED_LIBRARY_LIMIT,
  MATCHED_TERMINOLOGY_LIMIT,
  MATCHED_TRANSLATION_LIMIT,
  type MatchedTerminology,
} from '@/shared/glossary';

export const selectionTranslationLimits = Object.freeze({
  selection: 5_000,
  title: 200,
  domain: 255,
  context: 1_200,
  nearby: 300,
});

export type SelectionType = 'word' | 'phrase' | 'sentence' | 'paragraph';
export type SelectionMode = 'lookup' | 'translate';

export interface SelectionTranslationRequest {
  targetLanguage: TranslationLanguageCode;
  pageContext: {
    title: string;
    domain: string;
  };
  terminology: MatchedTerminology[];
  context: {
    sentence: string;
    before: string;
    after: string;
    selectionStart: number;
    selectionEnd: number;
  };
  selection: {
    type: SelectionType;
    mode: SelectionMode;
    text: string;
  };
}

export interface SelectionTranslationResult {
  translation: string;
  contextMeaning: string;
  sentenceTranslation: string;
}

export type SelectionTranslationStatus = 'loading' | 'success' | 'error';

export type SelectionTranslationEvent =
  | { type: 'preview'; result: Partial<SelectionTranslationResult> }
  | { type: 'completed'; result: SelectionTranslationResult }
  | { type: 'failed'; error: string };

function isBoundedString(value: unknown, maxLength: number): value is string {
  return typeof value === 'string' && value.length <= maxLength;
}

function isNonEmptyBoundedString(value: unknown, maxLength: number): value is string {
  return isBoundedString(value, maxLength) && Boolean(value.trim());
}

export function isSelectionTranslationRequest(value: unknown): value is SelectionTranslationRequest {
  if (!value || typeof value !== 'object') return false;
  const request = value as Partial<SelectionTranslationRequest>;
  const page = request.pageContext;
  const context = request.context;
  const selection = request.selection;

  if (!isTranslationLanguage(request.targetLanguage)
    || !page || !isBoundedString(page.title, selectionTranslationLimits.title)
    || !isBoundedString(page.domain, selectionTranslationLimits.domain)
    || !context || !isBoundedString(context.sentence, selectionTranslationLimits.context)
    || !isBoundedString(context.before, selectionTranslationLimits.nearby)
    || !isBoundedString(context.after, selectionTranslationLimits.nearby)
    || !Number.isInteger(context.selectionStart) || !Number.isInteger(context.selectionEnd)
    || context.selectionStart < 0 || context.selectionEnd < context.selectionStart
    || context.selectionEnd > context.sentence.length
    || !selection || !isBoundedString(selection.text, selectionTranslationLimits.selection)
    || !selection.text.trim()
    || !['word', 'phrase', 'sentence', 'paragraph'].includes(selection.type ?? '')
    || !['lookup', 'translate'].includes(selection.mode ?? '')
    || !Array.isArray(request.terminology)
    || request.terminology.length > MATCHED_TERMINOLOGY_LIMIT) return false;

  return request.terminology.every(term => term && typeof term === 'object'
    && isNonEmptyBoundedString(term.source, GLOSSARY_SOURCE_LIMIT)
    && Array.isArray(term.translations)
    && term.translations.length > 0
    && term.translations.length <= MATCHED_TRANSLATION_LIMIT
    && term.translations.every(translation => translation && typeof translation === 'object'
      && isNonEmptyBoundedString(translation.target, GLOSSARY_TARGET_LIMIT)
      && Array.isArray(translation.libraries)
      && translation.libraries.length > 0
      && translation.libraries.length <= MATCHED_LIBRARY_LIMIT
      && translation.libraries.every(library => isNonEmptyBoundedString(library, GLOSSARY_NAME_LIMIT))));
}
