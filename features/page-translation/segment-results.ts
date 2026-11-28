import type { PageBatchTranslation } from '@/shared/page-batch';
import type { SegmentGroup, TranslationSegment } from './segments';
import { getPageSegmentBlock } from './render-translation';

type Completed = { segment: TranslationSegment; result: PageBatchTranslation };

// 会话内分片汇总
export function createSegmentResults() {
  const pending = new Map<SegmentGroup, Map<number, Completed>>();

  function collect(segment: TranslationSegment, result: PageBatchTranslation): Completed | undefined {
    if (!segment.fragment) return { segment, result };
    const { group, index } = segment.fragment;
    const complete = group.complete;
    if (!complete || getPageSegmentBlock(complete)?.reason === 'stale') {
      pending.delete(group);
      return;
    }
    let entries = pending.get(group);
    if (!entries) {
      entries = new Map();
      pending.set(group, entries);
      // 纯标点尾片直接保留
      group.originals?.forEach((original, position) => {
        const text = original.sources.filter(source => source.node instanceof Text).map(source => source.value).join('');
        if (!/\p{L}/u.test(text)) entries!.set(position, {
          segment: original, result: { id: '', translation: original.text },
        });
      });
    }
    entries.set(index, { segment, result });
    if (!group.sealed || entries.size !== group.candidates.length) return;

    const ids = new Map([...complete.inline].map(([id, inline]) => [inline.element, id]));
    const parts: string[] = [];
    for (let position = 0; position < group.candidates.length; position++) {
      const entry = entries.get(position)!;
      let valid = true;
      const translated = entry.result.translation.replace(
        /\\(?:\\|\[\/?\d+\/?\])|\[(\/?)(\d+)(\/?)\]/gu,
        (token, close: string | undefined, id: string | undefined, atom: string | undefined) => {
          if (!id) return token;
          const inline = entry.segment.inline.get(Number(id));
          const mapped = inline && ids.get(inline.element);
          if (!mapped) { valid = false; return token; }
          return `[${close}${mapped}${atom}]`;
        },
      );
      if (!valid) { pending.delete(group); return; }
      const previous = entries.get(position - 1)?.segment.sources.at(-1);
      const first = entry.segment.sources[0];
      const space = previous && first && (/\s$/u.test(previous.value) || /^\s/u.test(first.value));
      parts.push((space ? ' ' : '') + translated);
    }
    let translation = parts.join('');
    // 衔接同一行内元素
    const seam = /(?<!\\)\[\/(\d+)\](\s*)\[\1\]/gu;
    for (;;) {
      const joined = translation.replace(seam, '$2');
      if (joined === translation) break;
      translation = joined;
    }
    pending.delete(group);
    const id = group.candidates.map((_, position) => entries.get(position)!.segment.id).find(Boolean)!;
    return { segment: { ...complete, id }, result: { id, translation } };
  }

  return {
    collect,
    clear: () => pending.clear(),
    get pendingCount() { return pending.size; },
    prune() {
      for (const group of pending.keys()) {
        if (!group.complete || getPageSegmentBlock(group.complete)?.reason === 'stale') pending.delete(group);
      }
    },
  };
}
