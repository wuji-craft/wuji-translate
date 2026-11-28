/**
 * 术语库数据模型
 */
import type { TranslationLanguageCode } from './languages';

export const GLOSSARY_DIRECTORY_KEY = 'glossary_libraries';
export const GLOSSARY_STORAGE_VERSION = 1;
export const GLOSSARY_TERM_LIMIT = 2000;
export const GLOSSARY_NAME_LIMIT = 40;
export const GLOSSARY_SOURCE_LIMIT = 200;
export const GLOSSARY_TARGET_LIMIT = 500;
export const MATCHED_TERMINOLOGY_LIMIT = 50;
export const MATCHED_TRANSLATION_LIMIT = 10;
export const MATCHED_LIBRARY_LIMIT = 20;

export function glossaryTermsKey(libraryId: string) {
  return `glossary_terms_${libraryId}`;
}

export interface GlossaryTermInput {
  source: string;
  target: string;
  targetLanguage: TranslationLanguageCode;
}

export interface GlossaryTerm extends GlossaryTermInput {
  id: string;
}

export interface MatchedTermTranslation {
  target: string;
  libraries: string[];
}

export interface MatchedTerminology {
  source: string;
  translations: MatchedTermTranslation[];
}

export interface GlossaryLibraryInput {
  name: string;
  description: string;
  enabled: boolean;
  domains: string[];
}

export interface GlossaryLibrary extends GlossaryLibraryInput {
  id: string;
  type: 'builtin' | 'custom';
  termCount: number;
  nameKey?: string;
  descriptionKey?: string;
}

export type UserGlossaryLibrary = GlossaryLibrary & { type: 'custom' };

export interface GlossaryDirectory {
  schemaVersion: typeof GLOSSARY_STORAGE_VERSION;
  initialized: true;
  builtinEnabled?: boolean;
  libraries: UserGlossaryLibrary[];
}

export type GlossaryAction =
  | { action: 'list' }
  | { action: 'terms'; libraryId: string }
  | { action: 'save-library'; libraryId?: string; library: GlossaryLibraryInput }
  | { action: 'remove-library'; libraryId: string }
  | { action: 'set-enabled'; libraryId: string; enabled: boolean }
  | { action: 'save-term'; libraryId: string; termId?: string; term: GlossaryTermInput }
  | { action: 'remove-term'; libraryId: string; termId: string };

export type GlossaryRequest = { type: 'glossary' } & GlossaryAction;
export type GlossaryError = 'missing' | 'readonly' | 'invalid' | 'duplicate' | 'limit' | 'storage';
export type GlossaryResult =
  | { ok: true; libraries: GlossaryLibrary[]; detail?: { libraryId: string; terms: GlossaryTerm[] } }
  | { ok: false; error: GlossaryError };

export function isGlossaryRequest(value: unknown): value is { type: 'glossary' } {
  return Boolean(value && typeof value === 'object' && 'type' in value && value.type === 'glossary');
}
