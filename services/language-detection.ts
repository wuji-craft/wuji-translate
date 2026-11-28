/**
 * 自动检测网页语言
 */
import { browser } from 'wxt/browser';

export interface DetectionResult {
  status: 'detected' | 'unknown' | 'unsupported' | 'error';
  language: string | null;
  reliable: boolean | null;
  candidates: Array<{ language: string; percentage: number }>;
}

export type DetectionState = DetectionResult['status'] | 'idle' | 'page-loading' | 'loading';

function emptyResult(status: DetectionResult['status'] = 'unknown'): DetectionResult {
  return { status, language: null, reliable: null, candidates: [] };
}

export function normalizeDetectedLanguage(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const code = value.trim().replaceAll('_', '-');
  if (['', 'und', 'mul', 'zxx', 'auto', 'unknown'].includes(code.toLowerCase())) return null;
  try {
    const locale = new Intl.Locale(code);
    if (locale.language === 'zh' && locale.script === 'Hans') return 'zh-CN';
    if (locale.language === 'zh' && locale.script === 'Hant') return locale.region === 'HK' ? 'zh-HK' : 'zh-TW';
    // 分不出简繁就保留 zh
    return locale.baseName;
  } catch {
    return null;
  }
}

async function withDetectionTimeout<T>(operation: () => Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      operation(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Language detection timed out')), 3000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export async function detectPageLanguage(tabId: number): Promise<DetectionResult> {
  if (typeof browser.tabs.detectLanguage !== 'function') return emptyResult('unsupported');
  try {
    const language = normalizeDetectedLanguage(await withDetectionTimeout(() => browser.tabs.detectLanguage(tabId)));
    return language ? { ...emptyResult('detected'), language } : emptyResult();
  } catch {
    return emptyResult('error');
  }
}

export async function detectTextLanguage(text: string): Promise<DetectionResult> {
  // 限制送入检测器的样本量
  const sample = text.replace(/\s+/gu, ' ').trim().slice(0, 10_000);
  if (!/\p{L}/u.test(sample)) return emptyResult();
  if (typeof browser.i18n.detectLanguage !== 'function') return emptyResult('unsupported');
  try {
    const result = await withDetectionTimeout(() => browser.i18n.detectLanguage(sample));
    const candidates = result.languages.flatMap(candidate => {
      const language = normalizeDetectedLanguage(candidate.language);
      const percentage = candidate.percentage;
      return language && Number.isFinite(percentage) && percentage > 0 && percentage <= 100
        ? [{ language, percentage }] : [];
    }).sort((a, b) => b.percentage - a.percentage);
    const primary = candidates[0];
    // percentage 是文本占比，不是正确率
    if (!result.isReliable || !primary) return { ...emptyResult(), reliable: result.isReliable, candidates };
    return { status: 'detected', language: primary.language, reliable: true, candidates };
  } catch {
    return emptyResult('error');
  }
}
