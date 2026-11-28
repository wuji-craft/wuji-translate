// 内容与术语指纹
import type { GlossaryMatcherEntry } from '../glossary-matcher';

export async function hashCacheValue(value: unknown): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

export function fingerprintGlossary(entries: readonly GlossaryMatcherEntry[]): Promise<string> {
  // 保留候选优先级
  return hashCacheValue(entries.map(entry => [entry.source, entry.target, entry.targetLanguage,
    entry.libraryId, entry.libraryName, entry.domains]));
}
