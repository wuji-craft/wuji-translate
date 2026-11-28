// 翻译缓存策略
export const translationCachePolicy = {
  maxBytes: 50_000_000,
  trimBytes: 40_000_000,
  maxIdleMs: 30 * 24 * 60 * 60 * 1000,
};

export interface TranslationCacheRecord {
  key: string;
  site: string;
  page: string;
  value: string;
  createdAt: number;
  lastUsedAt: number;
  bytes: number;
}

let database: Promise<IDBDatabase> | undefined;
let maintainedAt = 0;
const memory = new Map<string, TranslationCacheRecord>();

function remember(record: TranslationCacheRecord) {
  memory.delete(record.key);
  memory.set(record.key, record);
  while (memory.size > 512) memory.delete(memory.keys().next().value!);
}

function openDatabase(): Promise<IDBDatabase> {
  return database ??= new Promise<IDBDatabase>((resolve, reject) => {
    let blocked = false;
    const request = indexedDB.open('wuji-translation-cache', 1);
    request.onupgradeneeded = () => {
      const entries = request.result.createObjectStore('entries', { keyPath: 'key' });
      entries.createIndex('site', 'site');
      entries.createIndex('lastUsedAt', 'lastUsedAt');
      request.result.createObjectStore('meta');
    };
    request.onsuccess = () => {
      const db = request.result;
      if (blocked) { db.close(); return; }
      const reset = () => { database = undefined; memory.clear(); maintainedAt = 0; };
      db.onversionchange = () => { db.close(); reset(); };
      db.onclose = reset;
      resolve(db);
    };
    request.onerror = () => reject(request.error);
    request.onblocked = () => { blocked = true; reject(new Error('cache-database-blocked')); };
  }).catch(error => { database = undefined; throw error; });
}

function read<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function transaction<T>(operation: (entries: IDBObjectStore, meta: IDBObjectStore) => Promise<T>): Promise<T> {
  const db = await openDatabase();
  const tx = db.transaction(['entries', 'meta'], 'readwrite');
  const done = new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error('cache-transaction-aborted'));
    tx.onerror = () => { /* 由中止事件处理 */ };
  });
  try {
    const result = await operation(tx.objectStore('entries'), tx.objectStore('meta'));
    await done;
    return result;
  } catch (error) {
    try { tx.abort(); } catch { /* 事务可能已结束 */ }
    await done.catch(() => undefined);
    memory.clear();
    throw error;
  }
}

function prune(
  entries: IDBObjectStore,
  total: number,
  now: number,
  expiredOnly: boolean,
  targetBytes = translationCachePolicy.trimBytes,
): Promise<number> {
  return new Promise((resolve, reject) => {
    const request = entries.index('lastUsedAt').openCursor();
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor) { resolve(total); return; }
      const record = cursor.value as TranslationCacheRecord;
      const expired = now - record.lastUsedAt >= translationCachePolicy.maxIdleMs;
      if (!expired && (expiredOnly || total <= targetBytes)) { resolve(total); return; }
      total = Math.max(0, total - record.bytes);
      memory.delete(record.key);
      cursor.delete();
      cursor.continue();
    };
  });
}

export async function getStoredTranslations(keys: readonly string[]): Promise<Map<string, string>> {
  const now = Date.now();
  let maintained = false;
  const hits = await transaction(async (entries, meta) => {
    let total = (await read(meta.get('bytes')) as number | undefined) ?? 0;
    if (!maintainedAt || now - maintainedAt >= 3_600_000) {
      total = await prune(entries, total, now, true);
      maintained = true;
    }
    const result = new Map<string, string>();
    for (const key of keys) {
      // 事务内同步两层状态
      const record = memory.get(key) ?? await read(entries.get(key)) as TranslationCacheRecord | undefined;
      if (!record) { memory.delete(key); continue; }
      if (now - record.lastUsedAt >= translationCachePolicy.maxIdleMs) {
        total = Math.max(0, total - record.bytes);
        entries.delete(key);
        memory.delete(key);
        continue;
      }
      result.set(key, record.value);
      record.lastUsedAt = now;
      entries.put(record);
      remember(record);
    }
    meta.put(total, 'bytes');
    return result;
  });
  if (maintained) maintainedAt = now;
  return hits;
}

export async function putStoredTranslations(values: readonly Pick<TranslationCacheRecord, 'key' | 'site' | 'page' | 'value'>[]): Promise<void> {
  const now = Date.now();
  const records = values.map(value => {
    const record: TranslationCacheRecord = { ...value, createdAt: now, lastUsedAt: now, bytes: 0 };
    record.bytes = new TextEncoder().encode(JSON.stringify(record)).byteLength + 64;
    return record;
  }).filter(record => record.bytes <= translationCachePolicy.maxBytes);
  const write = () => transaction(async (entries, meta) => {
    let total = (await read(meta.get('bytes')) as number | undefined) ?? 0;
    total = await prune(entries, total, now, true);
    for (const record of records) {
      const previous = await read(entries.get(record.key)) as TranslationCacheRecord | undefined;
      total += record.bytes - (previous?.bytes ?? 0);
      entries.put(record);
      remember(record);
    }
    if (total > translationCachePolicy.maxBytes) total = await prune(entries, total, now, false);
    meta.put(total, 'bytes');
  });

  try {
    await write();
  } catch (error) {
    if (!(error instanceof DOMException) || error.name !== 'QuotaExceededError') throw error;

    // 提交清理
    await transaction(async (entries, meta) => {
      const total = (await read(meta.get('bytes')) as number | undefined) ?? 0;
      const incomingBytes = records.reduce((sum, record) => sum + record.bytes, 0);
      // 低于上限
      const targetBytes = Math.max(0, Math.min(translationCachePolicy.trimBytes, total - incomingBytes));
      const remaining = await prune(entries, total, Date.now(), false, targetBytes);
      meta.put(remaining, 'bytes');
    });

    // 最多重试一次
    await write();
  }
  maintainedAt = now;
}

export interface CacheSiteSummary {
  site: string;
  count: number;
  bytes: number;
}

export interface CacheSummary {
  count: number;
  bytes: number;
  maxBytes: number;
  sites: CacheSiteSummary[];
  localBytes: number | null;
  sessionBytes: number | null;
}

export type CacheClearTarget = { scope: 'all' } | { scope: 'site'; site: string };
export type CacheManagementResult =
  | { ok: true; action: 'summary'; data: CacheSummary }
  | { ok: true; action: 'clear'; removed: number }
  | { ok: false; error: 'invalid' | 'storage' };

export async function getTranslationCacheSummary(): Promise<Omit<CacheSummary, 'localBytes' | 'sessionBytes'>> {
  const now = Date.now();
  const summary = await transaction((entries, meta) => new Promise<Omit<CacheSummary, 'localBytes' | 'sessionBytes'>>((resolve, reject) => {
    const sites = new Map<string, CacheSiteSummary>();
    let count = 0, bytes = 0;
    const request = entries.openCursor();
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor) {
        meta.put(bytes, 'bytes');
        resolve({ count, bytes, maxBytes: translationCachePolicy.maxBytes,
          sites: [...sites.values()].sort((a, b) => b.bytes - a.bytes || a.site.localeCompare(b.site)) });
        return;
      }
      const record = cursor.value as TranslationCacheRecord;
      if (now - record.lastUsedAt >= translationCachePolicy.maxIdleMs) {
        cursor.delete();
        memory.delete(record.key);
      } else {
        const site = sites.get(record.site) ?? { site: record.site, count: 0, bytes: 0 };
        site.count++;
        site.bytes += record.bytes;
        sites.set(record.site, site);
        count++;
        bytes += record.bytes;
      }
      cursor.continue();
    };
  }));
  maintainedAt = now;
  return summary;
}

export async function clearTranslationCache(target: CacheClearTarget): Promise<number> {
  const removed = await transaction(async (entries, meta) => {
    if (target.scope === 'all') {
      const count = await read(entries.count());
      entries.clear();
      meta.put(0, 'bytes');
      return count;
    }
    let total = (await read(meta.get('bytes')) as number | undefined) ?? 0;
    return new Promise<number>((resolve, reject) => {
      let count = 0;
      const request = entries.index('site').openCursor(IDBKeyRange.only(target.site));
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) { meta.put(Math.max(0, total), 'bytes'); resolve(count); return; }
        const record = cursor.value as TranslationCacheRecord;
        total -= record.bytes;
        count++;
        cursor.delete();
        memory.delete(record.key);
        cursor.continue();
      };
    });
  });
  for (const [key, record] of memory) {
    if (target.scope === 'all' || record.site === target.site) memory.delete(key);
  }
  return removed;
}
