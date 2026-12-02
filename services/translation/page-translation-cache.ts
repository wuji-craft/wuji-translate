import { hashCacheValue } from './cache-fingerprint';
import { getStoredTranslations, putStoredTranslations } from './translation-cache-store';

export interface PageTranslationCache {
  getMany(keys: readonly string[]): Promise<Map<string, string>>;
  putMany(entries: ReadonlyMap<string, string>): Promise<void>;
}

export interface TranslationCacheScope {
  url: string;
  kind: 'batch' | 'selection' | 'subtitle';
  target: string;
  model: unknown;
  prompt: string;
  glossary: string;
}

export function createPageTranslationCache(scope: TranslationCacheScope): PageTranslationCache {
  const url = new URL(scope.url);
  url.username = '';
  url.password = '';
  const page = hashCacheValue(url.href);
  const profile = hashCacheValue([1, url.origin, scope.kind, scope.target, scope.model, scope.prompt, scope.glossary]);
  async function keyFor(key: string) { return hashCacheValue([await profile, key]); }
  return {
    async getMany(keys) {
      try {
        const ids = await Promise.all(keys.map(keyFor));
        const stored = await getStoredTranslations(ids);
        return new Map(keys.flatMap((key, index) => {
          const value = stored.get(ids[index]!);
          return value === undefined ? [] : [[key, value] as const];
        }));
      } catch {
        console.warn('Translation cache read failed');
        return new Map();
      }
    },
    async putMany(entries) {
      try {
        const records = await Promise.all([...entries].map(async ([key, value]) => ({
          key: await keyFor(key), site: url.origin, page: await page, value,
        })));
        await putStoredTranslations(records);
      } catch {
        console.warn('Translation cache write failed');
      }
    },
  };
}
