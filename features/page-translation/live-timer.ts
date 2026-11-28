// 实时值绑定
import { findClock, hasTimerContext, isCountdownStep } from '@/utils/live-timer';
import { findNumberSlots, isStandaloneDuration, type NumberSlot } from '@/utils/live-number';
import type { TranslationSegment } from './segments';

const samplingMs = 1100;
const settleMs = 1500;
const observationMs = 4000;
const extensionUi = '[data-wuji-page-translation], [data-wuji-page-preview], wuji-selection';
const inlineToken = /\\(?:\\|\[\/?\d+\/?\])|\[(\/?)(\d+)(\/?)\]/gu;

export interface LiveTimerBinding {
  owner: Element;
  parent: Element;
  signature: string;
  slots: ReadonlyMap<number, number>;
  fixed: readonly (string | undefined)[];
}

function readSnapshot(owner: Element, readText: (node: Text) => string = node => node.data) {
  const walker = owner.ownerDocument.createTreeWalker(owner, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode: node => node instanceof Element && node.matches(extensionUi)
      ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
  });
  const chunks: { node: Node; path: number; start: number; end: number }[] = [];
  const indices = new Map<Node, number>([[owner, -1]]);
  let text = '';
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (chunks.length >= 80 || text.length > 600) return;
    const path = indices.get(node.parentNode!)!;
    const start = text.length;
    if (node instanceof Text) text += readText(node);
    indices.set(node, chunks.length);
    chunks.push({ node, path, start, end: text.length });
  }
  const numbers = findNumberSlots(text);
  if (!numbers.length || text.length > 600) return;
  const clock = findClock(text);
  const clockSlot = clock ? numbers.findIndex(({ index }) => index === clock.index) : -1;
  const semantic = !!clock && (!!owner.closest('[role="timer"]') || chunks.some(({ node, start }) =>
    node instanceof Element && node.matches('[role="timer"]') && start <= clock.index
      && start + (node.textContent?.length ?? 0) >= clock.index + clock.value.length));
  const structure = chunks.map(({ node, path, start, end }) => {
    if (node instanceof Text) {
      const parts: (string | number)[] = [path];
      let cursor = start;
      for (const [index, slot] of numbers.entries()) {
        const stop = slot.index + slot.value.length;
        if (stop <= start || slot.index >= end) continue;
        parts.push(text.slice(cursor, Math.max(cursor, slot.index)), index);
        cursor = Math.min(stop, end);
      }
      parts.push(text.slice(cursor, end));
      return parts;
    }
    const element = node as Element;
    return [path, element.localName, element.getAttribute('href'), element.getAttribute('role'),
      element.getAttribute('hidden'), element.getAttribute('aria-hidden')];
  });
  const formats = numbers.map(({ value }) => value.includes(':') ? 'clock' : /[%％]$/u.test(value) ? 'percent' : 'number');
  const signature = JSON.stringify([owner.getAttribute('role'), owner.getAttribute('hidden'),
    owner.getAttribute('aria-hidden'), formats, structure]);
  return { text, numbers, clock, clockSlot, semantic, signature };
}

export function readLiveValues(binding: LiveTimerBinding): Map<number, string> | undefined {
  const { owner, parent, signature, fixed, slots } = binding;
  if (!owner.isConnected || owner.parentElement !== parent) return;
  const snapshot = readSnapshot(owner);
  if (!snapshot || snapshot.signature !== signature
    || fixed.some((value, index) => value !== undefined && value !== snapshot.numbers[index]?.value)) return;
  return new Map([...slots].map(([marker, index]) => [marker, snapshot.numbers[index]!.value]));
}

function valueTemplate(
  segment: TranslationSegment, numbers: readonly NumberSlot[], active: ReadonlySet<number>,
) {
  let visible = '';
  let cursor = 0;
  const offsets: number[] = [];
  const open = new Map<string, { offset: number; index: number }>();
  const wrappers: { from: number; to: number; start: number; end: number }[] = [];

  function appendText(to: number) {
    for (; cursor < to; cursor++) {
      offsets.push(cursor);
      visible += segment.text[cursor];
    }
  }

  for (const match of segment.text.matchAll(inlineToken)) {
    appendText(match.index);
    const [token, close, id, atom] = match;
    cursor = match.index + token.length;
    if (!id || atom) {
      offsets.push(match.index);
      visible += '\uFFFC';
    } else if (!close) {
      open.set(id, { offset: match.index, index: visible.length });
    } else {
      const marker = open.get(id);
      if (!marker) return;
      wrappers.push({ from: marker.offset, to: cursor, start: marker.index, end: visible.length });
      open.delete(id);
    }
  }
  appendText(segment.text.length);
  const visibleNumbers = findNumberSlots(visible);
  if (numbers.length !== visibleNumbers.length
    || numbers.some(({ value }, index) => value !== visibleNumbers[index]?.value)) return;
  const slots = new Map<number, number>();
  let text = '';
  let start = 0;
  for (const [index, { index: position, value }] of visibleNumbers.entries()) {
    if (!active.has(index)) continue;
    const end = position + value.length;
    let from = offsets[position]!;
    let to = offsets[end - 1]! + 1;
    for (const wrapper of wrappers) {
      if (wrapper.end <= position || wrapper.start >= end) continue;
      if (wrapper.start <= position && wrapper.end >= end) continue;
      if (wrapper.start < position || wrapper.end > end) return;
      from = Math.min(from, wrapper.from);
      to = Math.max(to, wrapper.to);
    }
    if (from < start) return;
    const marker = segment.inline.size + slots.size + 1;
    text += segment.text.slice(start, from) + `[${marker}/]`;
    slots.set(marker, index);
    start = to;
  }
  return { text: text + segment.text.slice(start), slots };
}

type Snapshot = NonNullable<ReturnType<typeof readSnapshot>>;
interface Track {
  parent: Element;
  snapshot: Snapshot;
  sampledAt: number;
  deadline: number;
  clockCandidate: boolean;
  changes: Map<number, number>;
  active: Set<number>;
  handled: boolean;
  timer?: number;
}

export function createLiveTimerTracker(
  view: Window, rescan: (owner: Element) => void, refresh: (owner: Element) => void,
  readText?: (node: Text) => string,
) {
  const tracks = new Map<Element, Track>();

  function cancel(track: Track) {
    if (track.timer !== undefined) view.clearTimeout(track.timer);
    track.timer = undefined;
  }

  function wake(owner: Element, track: Track, at: number) {
    cancel(track);
    track.timer = view.setTimeout(() => {
      track.timer = undefined;
      if (owner.isConnected) rescan(owner);
      else tracks.delete(owner);
    }, Math.max(0, at - view.performance.now()));
  }

  function update(owner: Element, track: Track, snapshot: Snapshot, now: number) {
    const before = track.snapshot;
    let changed = false;
    let changedFixed = false;
    for (const [index, { value }] of snapshot.numbers.entries()) {
      if (before.numbers[index]?.value === value) continue;
      changed = true;
      if (track.active.has(index)) continue;
      changedFixed = true;
      const lastChange = track.changes.get(index);
      const clockStep = track.clockCandidate && index === snapshot.clockSlot && before.clock && snapshot.clock
        && isCountdownStep(before.clock.seconds, snapshot.clock.seconds, now - track.sampledAt);
      if (clockStep || (lastChange !== undefined && now - lastChange <= observationMs)) {
        track.active.add(index);
        track.changes.delete(index);
      } else {
        track.changes.set(index, now);
      }
    }
    if (!changed) return;
    track.snapshot = snapshot;
    track.sampledAt = now;
    if (changedFixed) track.handled = false;
    refresh(owner);
    scheduleCandidate(owner, track, now);
  }

  function retryAt(track: Track, now: number): number {
    let at = track.active.size ? 0 : track.deadline;
    for (const change of track.changes.values()) {
      if (now - change < settleMs) at = Math.max(at, change + settleMs);
    }
    return at;
  }

  function scheduleCandidate(owner: Element, track: Track, now: number) {
    if (track.handled) return;
    const at = retryAt(track, now);
    if (at > now) wake(owner, track, at);
    else {
      cancel(track);
      rescan(owner);
    }
  }

  function prepare(segment: TranslationSegment, now: number): TranslationSegment | undefined {
    if (isStandaloneDuration(segment.original)) return;
    if (!findNumberSlots(segment.original).length) return segment;
    const owner = segment.anchor;
    const parent = owner.parentElement;
    if (!parent) return segment;
    const snapshot = readSnapshot(owner, readText);
    if (!snapshot || snapshot.text.trim() !== segment.original) return segment;
    let track = tracks.get(owner);
    if (!track || track.parent !== parent || track.snapshot.signature !== snapshot.signature) {
      if (track) cancel(track);
      const clockCandidate = snapshot.clockSlot >= 0 && (snapshot.semantic || hasTimerContext(segment.original));
      const active = new Set<number>();
      if (clockCandidate && snapshot.semantic) active.add(snapshot.clockSlot);
      track = { parent, snapshot, sampledAt: now, deadline: clockCandidate ? now + samplingMs : now,
        clockCandidate, changes: new Map(), active, handled: false };
      tracks.set(owner, track);
    }
    update(owner, track, snapshot, now);

    const at = retryAt(track, now);
    if (at > now) {
      if (track.timer === undefined) wake(owner, track, at);
      return;
    }
    if (!track.active.size) return segment;
    if (segment.display === 'translationOnly') {
      track.handled = true;
      return;
    }
    if (track.handled) return;
    const template = valueTemplate(segment, snapshot.numbers, track.active);
    if (!template) return;
    const range = owner.ownerDocument.createRange();
    range.selectNode(owner);
    const fixed = snapshot.numbers.map(({ value }, index) => track.active.has(index) ? undefined : value);
    return { ...segment, text: template.text, range,
      liveTimer: { owner, parent, signature: snapshot.signature, slots: template.slots, fixed } };
  }

  function markHandled(segment: TranslationSegment) {
    if (!segment.liveTimer) return;
    const track = tracks.get(segment.liveTimer.owner);
    if (track) track.handled = true;
  }

  function onChanges(targets: ReadonlySet<Node>, removedElements: boolean) {
    const owners = new Set<Element>();
    for (const target of targets) {
      for (let element = target instanceof Element ? target : target.parentElement; element; element = element.parentElement) {
        if (tracks.has(element)) owners.add(element);
      }
    }
    if (removedElements) {
      for (const [owner, track] of tracks) {
        if (owner.isConnected && owner.parentElement === track.parent) continue;
        cancel(track);
        tracks.delete(owner);
        refresh(owner);
        if (owner.isConnected) rescan(owner);
      }
    }
    for (const owner of owners) {
      const track = tracks.get(owner);
      if (!track) continue;
      const snapshot = readSnapshot(owner, readText);
      if (!snapshot || snapshot.signature !== track.snapshot.signature) {
        cancel(track);
        tracks.delete(owner);
        refresh(owner);
        rescan(owner);
      } else if (track.handled && snapshot.text === track.snapshot.text) {
        refresh(owner);
      } else {
        update(owner, track, snapshot, view.performance.now());
      }
    }
  }

  return {
    prepare, markHandled, onChanges,
    ownsMutation(target: Node) {
      for (let element = target instanceof Element ? target : target.parentElement; element; element = element.parentElement) {
        if (tracks.get(element)?.handled) return true;
      }
      return false;
    },
    isSuppressed(segment: TranslationSegment) {
      const track = tracks.get(segment.anchor);
      if (isStandaloneDuration(segment.original)) return true;
      const now = view.performance.now();
      return !!track && (track.active.size > 0 || retryAt(track, now) > now
        || track.snapshot.text.trim() !== segment.original);
    },
    dispose() {
      for (const track of tracks.values()) cancel(track);
      tracks.clear();
    },
  };
}
