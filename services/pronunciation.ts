/**
 * 划词翻译发音服务
 */
import { detectTextLanguage, normalizeDetectedLanguage } from '@/services/language-detection';
import type { SelectionMode } from '@/shared/selection-translation';

export type PronunciationPlaybackState = 'loading' | 'playing';

export interface PronunciationRequest {
  text: string;
  mode: SelectionMode;
  language?: string;
  context?: string;
  onState?: (state: PronunciationPlaybackState) => void;
}

// true：英文短文本优先使用有道；false：全部使用浏览器 TTS
const youdaoPronunciationEnabled = true;
const maximumYoudaoLength = 200;
const maximumSpeechChunkLength = 200;
const playbackStartTimeout = 8_000;
const voiceLoadTimeout = 800;
const englishPronunciationPattern = /^(?=.*\p{Script=Latin})[\p{Script=Latin}\p{M}\p{N}'’.\-\s,!?;:()]+$/u;
const activeUtterances = new Set<SpeechSynthesisUtterance>();

let playbackId = 0;
let stopCurrentPlayback: (() => void) | undefined;

function languageBase(language: string | null): string | null {
  if (!language) return null;
  try {
    return new Intl.Locale(language).language;
  } catch {
    return null;
  }
}

async function resolveLanguage(request: PronunciationRequest): Promise<string | null> {
  const configured = normalizeDetectedLanguage(request.language);
  if (configured) return configured;

  const sample = request.context?.trim() || request.text;
  const detected = await detectTextLanguage(sample);
  if (detected.status === 'detected' && detected.reliable && detected.language) {
    return detected.language;
  }
  return normalizeDetectedLanguage(document.documentElement.lang);
}

function shouldUseYoudao(text: string, language: string | null): boolean {
  return youdaoPronunciationEnabled
    && languageBase(language) === 'en'
    && text.length <= maximumYoudaoLength
    && englishPronunciationPattern.test(text);
}

function youdaoAudioUrl(text: string): string {
  return `https://dict.youdao.com/dictvoice?audio=${encodeURIComponent(text)}&type=2`;
}

function playRemoteAudio(
  text: string,
  id: number,
  onState?: PronunciationRequest['onState'],
): Promise<void> {
  return new Promise((resolve, reject) => {
    const audio = new Audio(youdaoAudioUrl(text));
    audio.preload = 'auto';
    let settled = false;
    let startTimer: ReturnType<typeof setTimeout> | undefined;

    const finish = (error?: unknown) => {
      if (settled) return;
      settled = true;
      clearTimeout(startTimer);
      audio.onplaying = null;
      audio.onended = null;
      audio.onerror = null;
      if (stopCurrentPlayback === stop) stopCurrentPlayback = undefined;
      if (error) reject(error);
      else resolve();
    };
    const stop = () => {
      audio.pause();
      audio.currentTime = 0;
      finish();
    };

    stopCurrentPlayback = stop;
    audio.onplaying = () => {
      clearTimeout(startTimer);
      if (id === playbackId) onState?.('playing');
    };
    audio.onended = () => finish();
    audio.onerror = () => finish(new Error('Remote pronunciation failed'));
    startTimer = setTimeout(() => {
      audio.pause();
      finish(new Error('Remote pronunciation timed out'));
    }, playbackStartTimeout);
    void audio.play().catch(error => finish(error));
  });
}

function preferredSpeechLanguage(language: string | null): string {
  const base = languageBase(language);
  if (base === 'en') return 'en-US';
  if (base === 'zh') return 'zh-CN';
  return language ?? '';
}

function loadSpeechVoices(synthesis: SpeechSynthesis): Promise<SpeechSynthesisVoice[]> {
  const voices = synthesis.getVoices();
  if (voices.length) return Promise.resolve(voices);
  return new Promise(resolve => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      synthesis.removeEventListener('voiceschanged', finish);
      resolve(synthesis.getVoices());
    };
    const timer = setTimeout(finish, voiceLoadTimeout);
    synthesis.addEventListener('voiceschanged', finish, { once: true });
  });
}

const excludedVoiceNames = [
  'albert', 'bad news', 'bahh', 'bells', 'boing', 'bubbles', 'cellos',
  'deranged', 'fred', 'good news', 'hysterical', 'microsoft david desktop', 'pipe organ', 'trinoids',
  'whisper', 'zarvox',
];

function voiceScore(voice: SpeechSynthesisVoice, language: string): number {
  const name = voice.name.toLowerCase();
  if (excludedVoiceNames.some(excluded => name === excluded || name.includes(`${excluded} (`))) return -1;
  const target = language.toLowerCase();
  const exactLanguage = voice.lang.toLowerCase() === target;
  if (!exactLanguage && languageBase(voice.lang) !== languageBase(language)) return -1;

  let score = exactLanguage ? 40 : 20;
  if (/natural/u.test(name)) score += 100;
  if (/premium|enhanced/u.test(name)) score += 90;
  if (/google/u.test(name)) score += 80;
  if (/online/u.test(name)) score += 70;
  if (/samantha|ava|allison|alex|aria|jenny|zira/u.test(name)) score += 60;
  if (voice.default) score += 50;
  if (voice.localService) score += 10;
  return score;
}

function chooseVoice(voices: SpeechSynthesisVoice[], language: string): SpeechSynthesisVoice | undefined {
  return voices
    .map(voice => ({ voice, score: voiceScore(voice, language) }))
    .filter(item => item.score >= 0)
    .sort((left, right) => right.score - left.score)[0]?.voice;
}

function splitSpeechText(text: string): string[] {
  if (text.length <= maximumSpeechChunkLength) return [text];
  const chunks: string[] = [];
  let current = '';

  const flush = () => {
    if (current) chunks.push(current);
    current = '';
  };

  const appendLongText = (value: string) => {
    let remaining = value;
    while (remaining.length > maximumSpeechChunkLength) {
      let end = remaining.lastIndexOf(' ', maximumSpeechChunkLength);
      if (end < maximumSpeechChunkLength / 2) end = maximumSpeechChunkLength;
      chunks.push(remaining.slice(0, end).trim());
      remaining = remaining.slice(end).trim();
    }
    current = remaining;
  };

  const sentences = Array.from(new Intl.Segmenter(undefined, { granularity: 'sentence' }).segment(text));
  for (const sentence of sentences) {
    const value = sentence.segment.replace(/\s+/gu, ' ').trim();
    if (!value) continue;
    if (!current) {
      appendLongText(value);
      continue;
    }
    const combined = `${current} ${value}`;
    if (combined.length <= maximumSpeechChunkLength) current = combined;
    else {
      flush();
      appendLongText(value);
    }
  }
  flush();
  return chunks.length ? chunks : [text];
}

async function playBrowserSpeech(
  text: string,
  language: string | null,
  id: number,
  onState?: PronunciationRequest['onState'],
): Promise<void> {
  const synthesis = window.speechSynthesis;
  if (!synthesis || typeof SpeechSynthesisUtterance === 'undefined') {
    throw new Error('Speech synthesis unavailable');
  }
  const speechLanguage = preferredSpeechLanguage(language);
  const voices = await loadSpeechVoices(synthesis);
  if (id !== playbackId) return;
  const voice = chooseVoice(voices, speechLanguage);

  return new Promise((resolve, reject) => {
    const chunks = splitSpeechText(text);
    let chunkIndex = 0;
    let utterance: SpeechSynthesisUtterance | undefined;
    let startTimer: ReturnType<typeof setTimeout> | undefined;
    let settled = false;

    const finish = (error?: unknown) => {
      if (settled) return;
      settled = true;
      clearTimeout(startTimer);
      if (utterance) {
        activeUtterances.delete(utterance);
        utterance.onstart = null;
        utterance.onend = null;
        utterance.onerror = null;
      }
      if (stopCurrentPlayback === stop) stopCurrentPlayback = undefined;
      if (error) reject(error);
      else resolve();
    };
    const stop = () => {
      synthesis.cancel();
      activeUtterances.clear();
      finish();
    };

    stopCurrentPlayback = stop;
    synthesis.cancel();

    const speakNext = () => {
      if (settled || id !== playbackId) return;
      const chunk = chunks[chunkIndex++];
      if (!chunk) {
        finish();
        return;
      }
      utterance = new SpeechSynthesisUtterance(chunk);
      activeUtterances.add(utterance);
      if (speechLanguage) utterance.lang = speechLanguage;
      if (voice) utterance.voice = voice;
      utterance.volume = 1;
      utterance.rate = 1;
      utterance.pitch = 1;
      utterance.onstart = () => {
        clearTimeout(startTimer);
        if (id === playbackId) onState?.('playing');
      };
      utterance.onend = () => {
        clearTimeout(startTimer);
        activeUtterances.delete(utterance!);
        // Chrome 在 onend 中同步 speak 可能丢弃下一段
        setTimeout(speakNext, 0);
      };
      utterance.onerror = event => {
        activeUtterances.delete(utterance!);
        if (event.error === 'canceled' || event.error === 'interrupted') finish();
        else finish(new Error(event.error || 'Speech synthesis failed'));
      };
      startTimer = setTimeout(() => {
        synthesis.cancel();
        activeUtterances.delete(utterance!);
        finish(new Error('Speech synthesis timed out'));
      }, playbackStartTimeout);
      synthesis.speak(utterance);
    };
    speakNext();
  });
}

export function stopPronunciation(): void {
  playbackId++;
  const stop = stopCurrentPlayback;
  stopCurrentPlayback = undefined;
  stop?.();
  activeUtterances.clear();
  window.speechSynthesis?.cancel();
}

export async function playPronunciation(request: PronunciationRequest): Promise<void> {
  const text = request.text.replace(/\s+/gu, ' ').trim();
  if (!text) return;

  stopPronunciation();
  const id = playbackId;
  request.onState?.('loading');
  const language = await resolveLanguage({ ...request, text });
  if (id !== playbackId) return;

  if (shouldUseYoudao(text, language)) {
    try {
      await playRemoteAudio(text, id, request.onState);
      return;
    } catch {
      if (id !== playbackId) return;
      request.onState?.('loading');
    }
  }

  if (id !== playbackId) return;
  await playBrowserSpeech(text, language, id, request.onState);
}
