/**
 * 术语匹配
 */
import AhoCorasick from 'modern-ahocorasick';
import { getDomain } from 'tldts';
import { MATCHED_LIBRARY_LIMIT, MATCHED_TRANSLATION_LIMIT } from '../shared/glossary';
import type { TranslationLanguageCode } from '../shared/languages';

export interface GlossaryMatcherEntry {
  source: string;
  target: string;
  targetLanguage: TranslationLanguageCode;
  libraryId: string;
  libraryName: string;
  domains: string[];
}

export interface GlossaryMatchOccurrence {
  start: number;
  end: number;
}

export interface GlossaryMatchTranslation {
  target: string;
  libraries: string[];
}

export interface GlossaryTextMatch {
  source: string;
  translations: GlossaryMatchTranslation[];
  occurrences: GlossaryMatchOccurrence[];
}

export interface GlossaryMatchOptions {
  maxTerms?: number;
}

interface SourceCandidate {
  target: string;
  targetLanguage: TranslationLanguageCode;
  libraryId: string;
  libraryName: string;
  domains: string[];
}

interface SourcePattern {
  source: string;
  candidates: SourceCandidate[];
}

interface ApplicableMatch {
  source: string;
  start: number;
  end: number;
  translations: GlossaryMatchTranslation[];
}

const latinWordCharacter = /[\p{Script=Latin}\p{Number}_]/u;

function characterBefore(text: string, index: number): string {
  if (index === 0) return '';
  const low = text.charCodeAt(index - 1);
  if (low >= 0xdc00 && low <= 0xdfff && index > 1) {
    const high = text.charCodeAt(index - 2);
    if (high >= 0xd800 && high <= 0xdbff) return text.slice(index - 2, index);
  }
  return text[index - 1] ?? '';
}

function characterAfter(text: string, index: number): string {
  const codePoint = text.codePointAt(index);
  return codePoint === undefined ? '' : String.fromCodePoint(codePoint);
}

function hasValidBoundary(text: string, start: number, end: number, source: string): boolean {
  const first = characterAfter(source, 0);
  const last = characterBefore(source, source.length);
  const left = characterBefore(text, start);
  const right = characterAfter(text, end);

  if (latinWordCharacter.test(first) && latinWordCharacter.test(left)) return false;
  if (latinWordCharacter.test(last) && latinWordCharacter.test(right)) return false;
  return true;
}

function appliesToHostname(domains: readonly string[], hostname: string): boolean {
  const normalizedHostname = hostname.toLowerCase().replace(/\.$/u, '');

  return domains.some(value => {
    const domain = value.toLowerCase().replace(/\.$/u, '');
    if (domain === '*') return true;
    if (normalizedHostname === domain) return true;

    const registrableDomain = getDomain(domain, { allowPrivateDomains: true });
    return registrableDomain === domain && normalizedHostname.endsWith(`.${domain}`);
  });
}

function compilePatterns(entries: readonly GlossaryMatcherEntry[]): SourcePattern[] {
  const patterns = new Map<string, SourcePattern>();

  for (const entry of entries) {
    const source = entry.source.trim();
    if (!source) continue;

    let pattern = patterns.get(source);
    if (!pattern) {
      pattern = { source, candidates: [] };
      patterns.set(source, pattern);
    }

    const duplicate = pattern.candidates.some(candidate =>
      candidate.targetLanguage === entry.targetLanguage
      && candidate.target === entry.target
      && candidate.libraryId === entry.libraryId,
    );
    if (!duplicate) {
      pattern.candidates.push({
        target: entry.target,
        targetLanguage: entry.targetLanguage,
        libraryId: entry.libraryId,
        libraryName: entry.libraryName,
        domains: entry.domains,
      });
    }
  }

  return [...patterns.values()];
}

function mergeTranslations(
  candidates: readonly SourceCandidate[],
  targetLanguage: TranslationLanguageCode,
  hostname: string,
): GlossaryMatchTranslation[] {
  const translations = new Map<string, Set<string>>();

  for (const candidate of candidates) {
    if (candidate.targetLanguage !== targetLanguage
      || !appliesToHostname(candidate.domains, hostname)) continue;
    let libraries = translations.get(candidate.target);
    if (!libraries) {
      libraries = new Set();
      translations.set(candidate.target, libraries);
    }
    libraries.add(candidate.libraryName);
  }

  return [...translations].map(([target, libraries]) => ({
    target,
    libraries: [...libraries].slice(0, MATCHED_LIBRARY_LIMIT),
  })).slice(0, MATCHED_TRANSLATION_LIMIT);
}

export class GlossaryMatcher {
  private readonly matcher: AhoCorasick<SourcePattern>;

  constructor(entries: readonly GlossaryMatcherEntry[]) {
    const patterns = compilePatterns(entries);
    this.matcher = new AhoCorasick(patterns.map(pattern => ({
      pattern: pattern.source,
      data: pattern,
    })));
  }

  match(
    text: string,
    targetLanguage: TranslationLanguageCode,
    hostname: string,
    options: GlossaryMatchOptions = {},
  ): GlossaryTextMatch[] {
    if (!text) return [];

    const applicable: ApplicableMatch[] = [];
    for (const hit of this.matcher.iterate(text)) {
      if (!hasValidBoundary(text, hit.start, hit.end, hit.pattern)) continue;

      const pattern = hit.data;
      if (!pattern) continue;
      const translations = mergeTranslations(pattern.candidates, targetLanguage, hostname);
      if (!translations.length) continue;

      applicable.push({
        source: hit.pattern,
        start: hit.start,
        end: hit.end,
        translations,
      });
    }

    applicable.sort((left, right) =>
      left.start - right.start
      || right.end - right.start - (left.end - left.start),
    );

    const matches = new Map<string, GlossaryTextMatch>();
    let previousEnd = -1;
    for (const hit of applicable) {
      if (hit.start < previousEnd) continue;
      previousEnd = hit.end;

      let match = matches.get(hit.source);
      if (!match) {
        match = { source: hit.source, translations: hit.translations, occurrences: [] };
        matches.set(hit.source, match);
      }
      match.occurrences.push({ start: hit.start, end: hit.end });
    }

    const result = [...matches.values()].sort((left, right) =>
      left.occurrences[0]!.start - right.occurrences[0]!.start
      || right.source.length - left.source.length
      || left.source.localeCompare(right.source),
    );

    if (options.maxTerms === undefined) return result;
    if (!Number.isSafeInteger(options.maxTerms) || options.maxTerms < 0) {
      throw new RangeError('maxTerms must be a non-negative safe integer');
    }
    return result.slice(0, options.maxTerms);
  }
}
