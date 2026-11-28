// 段落译文区与行内还原
import { createInline, readLayout } from '@/features/page-translation/render-translation';
import { readSourceTypography } from '@/utils/source-typography';
import type { DetectedParagraph } from './detect-paragraph';
import type { ParagraphChunk } from './paragraph-request';

export function restoreParagraphInline(document: Document, chunks: ParagraphChunk[], results: Map<string, string>) {
  const fragment = document.createDocumentFragment();
  for (const chunk of chunks) {
    const result = results.get(chunk.item.id);
    if (!result) throw new Error('invalid-response');
    if (fragment.childNodes.length && chunk.separator) fragment.append(chunk.separator);
    const layout = readLayout(result);
    const stack: { id: number; node: HTMLElement | DocumentFragment }[] = [{ id: 0, node: fragment }];
    for (const [index, text] of layout.slots.entries()) {
      const current = stack.at(-1)!;
      current.node.append(text);
      const marker = layout.markers[index];
      if (!marker) continue;
      const source = chunk.inline.get(marker.id);
      if (!source) throw new Error('invalid-response');
      if (marker.kind === 'close') {
        if (current.id !== marker.id) throw new Error('invalid-response');
        stack.pop();
      } else if (marker.kind === 'atom') {
        if (source.preservedText === undefined) throw new Error('invalid-response');
        const node = createInline(document, source, false);
        node.textContent = source.preservedText;
        current.node.append(node);
      } else {
        const node = createInline(document, source, false);
        current.node.append(node);
        stack.push({ id: marker.id, node });
      }
    }
    if (stack.length !== 1) throw new Error('invalid-response');
  }
  return fragment;
}

const styles = `
:host { display:block !important; margin:4px 0 14px !important; }
:host([hidden]) { display:none !important; }
.result {
  padding:5px 8px 5px 11px; border-left:2px solid #ffd400;
  background:rgba(128,128,128,.07);
  background:color-mix(in srgb, currentColor 4.5%, transparent);
  border-radius:0 5px 5px 0;
}
.heading { display:flex; align-items:center; justify-content:space-between; gap:6px; margin-bottom:2px; }
.label { color:inherit; font-size:11px; line-height:1.3; overflow-wrap:anywhere; }
.body { white-space:pre-wrap; overflow-wrap:anywhere; }
button {
  align-self:start; font:inherit; font-size:11px; line-height:1.3; color:inherit;
  padding:3px 6px; border:1px solid rgba(128,128,128,.3); border-radius:4px;
  background:transparent; cursor:pointer;
}
.close {
  font-size:10px; padding:2px 4px; border:0;
  color:inherit; color:color-mix(in srgb, currentColor 72%, transparent);
}
.close:hover, .close:focus-visible {
  color:inherit; background:rgba(128,128,128,.14);
}
@media (hover:none), (pointer:coarse) {
  .close { min-height:32px; min-width:32px; }
}
`;

export function mountParagraphResult(paragraph: DetectedParagraph, copy: { label: string; collapse: string; loading: string; failed: string; authFailed: string; retry: string },
  onRetry: () => void, onCollapse: () => void) {
  const { container, after } = paragraph.insertion;
  const document = container.ownerDocument;
  const host = document.createElement('span');
  host.setAttribute('data-wuji-paragraph-translation', '');
  host.setAttribute('data-wuji-page-translation', '');
  const original = document.defaultView!.getComputedStyle(paragraph.owner);
  const typography = readSourceTypography(paragraph.sourceParts.flatMap(part =>
    'preserve' in part && !part.preserve ? [{ node: part.node, parent: part.node.parentElement, value: part.text }] : [],
  )) ?? original;
  host.style.setProperty('font-family', original.fontFamily, 'important');
  host.style.setProperty('font-size', original.fontSize, 'important');
  host.style.setProperty('color', original.color, 'important');
  const shadow = host.attachShadow({ mode: 'open' });
  const stylesheet = document.createElement('style');
  stylesheet.textContent = styles;
  const result = document.createElement('div');
  result.className = 'result';
  const heading = document.createElement('div');
  heading.className = 'heading';
  const label = document.createElement('span');
  label.className = 'label';
  label.textContent = copy.label;
  const body = document.createElement('div');
  body.className = 'body';
  body.style.fontSize = typography.fontSize;
  body.style.lineHeight = typography.lineHeight;
  body.dir = 'auto';
  body.setAttribute('aria-live', 'polite');
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'close';
  close.textContent = copy.collapse;
  close.onclick = () => { host.hidden = true; onCollapse(); };
  const retry = document.createElement('button');
  retry.type = 'button';
  retry.textContent = copy.retry;
  retry.onclick = onRetry;
  heading.append(label, close);
  result.append(heading, body);
  shadow.append(stylesheet, result);
  container.insertBefore(host, after.nextSibling);
  return {
    loading() { host.hidden = false; body.textContent = copy.loading; },
    present(fragment: DocumentFragment) { body.replaceChildren(fragment); },
    failed(authFailed: boolean) { body.replaceChildren(authFailed ? copy.authFailed : copy.failed, ' ', retry); },
    reopen() { host.hidden = false; },
    remove() { host.remove(); },
  };
}
