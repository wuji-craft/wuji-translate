/**
 * 判断划词翻译是否需要隐藏触发器
 */
import { detectTextLanguage, normalizeDetectedLanguage, type DetectionResult } from '@/services/language-detection';
import { isTranslationLanguage, translationLanguageCodes, type TranslationLanguageCode } from '@/shared/languages';

const detectionCache = new Map<string, Promise<DetectionResult | null>>();
const variantLanguages = new Set(translationLanguageCodes.filter(code => code.includes('-')).map(code => code.split('-')[0]));

function compareLanguages(detected: string, target: TranslationLanguageCode): boolean {
  const source = normalizeDetectedLanguage(detected);
  const destination = normalizeDetectedLanguage(target);
  if (!source || !destination) return false;
  if (source.toLowerCase() === destination.toLowerCase()) return true;
  const from = new Intl.Locale(source);
  const to = new Intl.Locale(destination);
  // 保留地区和写法的差别（如：葡萄牙语和巴西葡萄牙语，不能直接算作一样）
  if (from.language !== to.language || variantLanguages.has(to.language)) return false;
  return !from.script && !to.script;
}

//检查本地语言是否需要隐藏触发器
function checkLocalLetters(letters: string, target: TranslationLanguageCode): boolean | null {
  if (/^\p{Script=Hangul}+$/u.test(letters)) return target === 'ko';
  const hasKana = /[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(letters);
  if (hasKana && /^[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}\u30fc]+$/u.test(letters)) return target === 'ja';
  if (/^\p{Script=Latin}+$/u.test(letters) && ['zh-CN', 'zh-TW', 'zh-HK', 'ja', 'ko'].includes(target)) return false;
  if (/^\p{Script=Han}+$/u.test(letters)) {
    // 中文按汉字判断
    if (target.startsWith('zh-')) return true;
    if (target === 'en') return false;
  }

  const scripts = [
    /\p{Script=Latin}/u, /\p{Script=Han}/u,
    /[\p{Script=Hiragana}\p{Script=Katakana}]/u,
    /\p{Script=Hangul}/u, /\p{Script=Cyrillic}/u,
  ].filter(pattern => pattern.test(letters)).length;
  const other = /[^\p{Script=Latin}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Cyrillic}\u30fc]/u.test(letters);
  return scripts + Number(other) > 1 ? false : null;
}

function detectCached(text: string): Promise<DetectionResult | null> {
  const cached = detectionCache.get(text);
  if (cached) return cached;
  const task = detectTextLanguage(text).catch(() => null).then(result => {
    // 失败允许下次重试
    if (result?.status !== 'detected' && detectionCache.get(text) === task) detectionCache.delete(text);
    return result;
  });
  detectionCache.set(text, task);
  if (detectionCache.size > 32) detectionCache.delete(detectionCache.keys().next().value!);
  return task;
}

function reliableLanguage(result: DetectionResult | null): string | null {
  const primary = result?.candidates[0];
  return result?.status === 'detected' && result.reliable === true
    && result.candidates.length === 1 && primary?.percentage === 100 ? primary.language : null;
}

export async function shouldHideSelection(text: string, target: TranslationLanguageCode | undefined, context = ''): Promise<boolean> {
  if (!isTranslationLanguage(target)) return false;
  const sample = text.normalize('NFC').replace(/\s+/gu, ' ').trim();
  // 不以截取样本判断全文
  if (!sample || sample.length > 10_000) return false;
  const letters = sample.match(/\p{L}/gu)?.join('') ?? '';
  if (!letters) return false;
  const local = checkLocalLetters(letters, target);
  if (local !== null) return local;

  const nearby = context.normalize('NFC').replace(/\s+/gu, ' ').trim();
  const useContext = target === 'en' && sample.length <= 40 && /^[A-Za-z]+(?:['’-][A-Za-z]+)*$/u.test(sample)
    && nearby.length > sample.length && nearby.length <= 500 && nearby.includes(sample);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let expired = false;
  const decide = async () => {
    const language = reliableLanguage(await detectCached(sample));
    if (language) return compareLanguages(language, target);
    if (expired || !useContext) return false;
    const contextLanguage = reliableLanguage(await detectCached(nearby));
    return contextLanguage !== null && compareLanguages(contextLanguage, target);
  };
  try {
    return await Promise.race([
      decide(),
      new Promise<boolean>(resolve => { timer = setTimeout(() => { expired = true; resolve(false); }, 150); }),
    ]);
  } finally {
    expired = true;
    clearTimeout(timer);
  }
}
