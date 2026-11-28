import { GripHorizontal } from '@lucide/vue';
import { h, render } from 'vue';
import type { PagePillPosition } from '@/shared/page-batch';

// 顶部胶囊状态提示
export interface StatusPillCopy {
  identifying: string;
  translating: string;
  enabled: string;
  overviewTranslating: string;
  overviewComplete: string;
  paused: string;
  auth: string;
  stop: string;
  stopped: string;
  icon: string;
  drag: string;
}

type PillState = 'identifying' | 'translating' | 'enabled' | 'paused' | 'stopped' | 'auth';

export function createStatusPill(
  document: Document,
  copy: StatusPillCopy,
  onStop: () => void,
  initialPosition: PagePillPosition | undefined,
  savePosition: (position: PagePillPosition | null) => void,
) {
  const host = document.createElement('div');
  host.setAttribute('data-wuji-page-translation', '');
  host.setAttribute('translate', 'no');
  host.style.cssText = 'all:initial!important;position:fixed!important;top:16px!important;left:50%!important;transform:translateX(-50%)!important;z-index:2147483646!important;width:max-content!important;max-width:calc(100vw - 24px)!important';
  const root = host.attachShadow({ mode: 'closed' });
  const style = document.createElement('style');
  style.textContent = `
    .pill{box-sizing:border-box;display:flex;align-items:center;gap:8px;padding:4px 6px 4px 10px;border:1px solid #dededb;border-radius:999px;background:#fff;color:#202124;opacity:.7;box-shadow:0 3px 12px #20212410;font:13px/1.7 system-ui,sans-serif;transition:opacity .24s}
    .quiet{opacity:.3;box-shadow:0 2px 7px #20212408}
    .quiet:not(.fade):hover{opacity:.7}
    .fade{opacity:0;pointer-events:none}
    .auth-toast{gap:10px;padding:12px 18px;border-color:#36383c;border-radius:10px;background:#202124;color:#fff;opacity:1;box-shadow:0 8px 24px #0f172a26;font-size:14px;overflow-wrap:anywhere}
    .auth-toast img{opacity:1}
    .mark{position:relative;display:grid;place-items:center;flex:0 0 19px;height:19px}
    img{width:19px;height:19px;border-radius:4px;opacity:.4}
    button{font:inherit;cursor:pointer;color:#595d64;border:0;background:transparent;border-radius:999px;padding:5px 8px;white-space:nowrap}
    button:hover{background:#efefec;color:#202124}
    button:focus-visible{outline:2px solid #525c79;outline-offset:2px}
    .grip{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);display:grid;place-items:center;width:28px;height:28px;padding:0;background:transparent;opacity:0;pointer-events:none;cursor:grab;touch-action:none}
    .grip svg{width:16px;height:16px}
    .pill:hover .grip,.grip:hover,.grip:focus-visible,.grip.dragging{opacity:1;pointer-events:auto}
    .grip.dragging{cursor:grabbing}
    .pill:hover .mark:has(.grip:not([hidden])) img,.mark:has(.grip:focus-visible,.grip.dragging) img{visibility:hidden}
    @media(any-pointer:coarse){
      .grip{opacity:1;pointer-events:auto}
      .mark:has(.grip:not([hidden])) img{visibility:hidden}
    }
    .separator{width:1px;height:13px;background:#dededb}
    .status-text,.status-size{display:grid}
    .status-text>*,.status-size>*{grid-area:1/1}
    .status-text.steady{white-space:nowrap}
    .status-size{visibility:hidden;pointer-events:none;user-select:none}
    .status-label.translating{color:#3456a8}
    @supports(background-clip:text){
      .status-label.translating{background:linear-gradient(90deg,#3456a8,#7360c8,#387cce,#3456a8);background-size:200% 100%;background-clip:text;-webkit-background-clip:text;color:transparent;animation:text-flow 3s linear infinite}
    }
    @keyframes text-flow{from{background-position:200% 50%}to{background-position:0% 50%}}
    @media(prefers-reduced-motion:reduce){.pill{transition:none}.status-label.translating{animation:none}}
    [hidden]{display:none!important}
  `;
  const pill = document.createElement('div');
  pill.className = 'pill';
  const icon = document.createElement('img');
  icon.src = copy.icon;
  icon.alt = '';
  const label = document.createElement('span');
  label.className = 'status-label';
  label.setAttribute('role', 'status');
  const statusText = document.createElement('span');
  statusText.className = 'status-text';
  // 按最长文案预留宽度
  const statusSize = document.createElement('span');
  statusSize.className = 'status-size';
  statusSize.setAttribute('aria-hidden', 'true');
  statusSize.append(...[copy.identifying, copy.translating, copy.enabled].map(text => {
    const item = document.createElement('span');
    item.textContent = text;
    return item;
  }));
  statusText.append(statusSize, label);
  const separator = document.createElement('span');
  separator.className = 'separator';
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = copy.stop;
  button.addEventListener('click', onStop);
  const grip = document.createElement('button');
  grip.type = 'button';
  grip.className = 'grip';
  grip.title = copy.drag;
  grip.setAttribute('aria-label', copy.drag);
  render(h(GripHorizontal, { 'aria-hidden': 'true' }), grip);
  const mark = document.createElement('span');
  mark.className = 'mark';
  mark.append(icon, grip);
  pill.append(mark, statusText, separator, button);
  root.append(style, pill);

  const view = document.defaultView;
  let timer: number | undefined;
  let current: PillState | undefined;
  let position = initialPosition ?? null;
  let drag: { id: number; x: number; y: number; left: number; top: number; moved: boolean } | undefined;
  const viewport = view?.visualViewport;

  function bounds() {
    const left = (viewport?.offsetLeft ?? 0) + 8;
    const top = (viewport?.offsetTop ?? 0) + 8;
    return {
      left,
      top,
      width: Math.max(0, (viewport?.width ?? view?.innerWidth ?? 0) - 16 - pill.offsetWidth),
      height: Math.max(0, (viewport?.height ?? view?.innerHeight ?? 0) - 16 - pill.offsetHeight),
    };
  }

  function place() {
    const area = bounds();
    const center = (viewport?.offsetLeft ?? 0) + (viewport?.width ?? view?.innerWidth ?? 0) / 2;
    const savedPosition = current === 'auth' ? null : position;
    const left = savedPosition ? area.left + savedPosition.x * area.width
      : Math.max(area.left, Math.min(center - pill.offsetWidth / 2, area.left + area.width));
    const top = area.top + (savedPosition ? savedPosition.y * area.height : Math.min(8, area.height));
    host.style.setProperty('left', `${left}px`, 'important');
    host.style.setProperty('top', `${top}px`, 'important');
    host.style.setProperty('transform', 'none', 'important');
  }

  function resize() {
    host.style.setProperty('max-width', `calc(${viewport?.width ?? view?.innerWidth ?? 0}px - 16px)`, 'important');
    place();
  }

  function moveTo(left: number, top: number) {
    const area = bounds();
    const fraction = (distance: number, range: number) => range ? Math.max(0, Math.min(1, distance / range)) : 0;
    position = { x: fraction(left - area.left, area.width), y: fraction(top - area.top, area.height) };
    place();
  }

  function reset() {
    position = null;
    place();
    savePosition(null);
  }

  grip.addEventListener('pointerdown', event => {
    if (!event.isPrimary || event.button !== 0 || drag) return;
    grip.setPointerCapture(event.pointerId);
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY,
      left: host.offsetLeft, top: host.offsetTop, moved: false };
  });
  grip.addEventListener('pointermove', event => {
    if (!drag || drag.id !== event.pointerId) return;
    const dx = event.clientX - drag.x;
    const dy = event.clientY - drag.y;
    if (!drag.moved && Math.hypot(dx, dy) < 4) return;
    drag.moved = true;
    grip.classList.add('dragging');
    moveTo(drag.left + dx, drag.top + dy);
  });

  function finishDrag(event: PointerEvent) {
    if (!drag || drag.id !== event.pointerId) return;
    const moved = drag.moved;
    drag = undefined;
    grip.classList.remove('dragging');
    if (moved) savePosition(position);
  }

  grip.addEventListener('pointerup', finishDrag);
  grip.addEventListener('pointercancel', finishDrag);
  grip.addEventListener('lostpointercapture', finishDrag);
  grip.addEventListener('dblclick', reset);
  grip.addEventListener('keydown', event => {
    const steps: Record<string, [number, number]> = {
      ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1],
    };
    const step = Object.hasOwn(steps, event.key) ? steps[event.key] : undefined;
    if (!step) return;
    event.preventDefault();
    const [dx, dy] = step;
    moveTo(host.offsetLeft + dx * 12, host.offsetTop + dy * 12);
    savePosition(position);
  });
  grip.addEventListener('click', event => {
    if (event.detail === 0) reset();
  });

  function clear() {
    view?.clearTimeout(timer);
    drag = undefined;
    grip.classList.remove('dragging');
    view?.removeEventListener('resize', resize);
    viewport?.removeEventListener('resize', resize);
    viewport?.removeEventListener('scroll', resize);
    host.remove();
    current = undefined;
  }

  function show(state: PillState, completed = false) {
    if (current === 'stopped' && state === 'stopped') return;
    view?.clearTimeout(timer);
    current = state;
    pill.classList.remove('fade');
    pill.classList.toggle('auth-toast', state === 'auth');
    pill.classList.toggle('quiet', completed || state === 'stopped');
    label.classList.toggle('translating', state === 'translating');
    const steady = state === 'identifying' || state === 'translating' || state === 'enabled';
    statusText.classList.toggle('steady', steady);
    statusSize.hidden = !steady;
    button.hidden = separator.hidden = state === 'paused' || state === 'stopped' || state === 'auth';
    if (label.textContent !== copy[state]) label.textContent = copy[state];
    grip.hidden = state === 'stopped' || state === 'auth';
    if (!host.isConnected) {
      document.documentElement.append(host);
      view?.addEventListener('resize', resize);
      viewport?.addEventListener('resize', resize);
      viewport?.addEventListener('scroll', resize);
    }
    resize();
    if (state === 'auth') {
      timer = view?.setTimeout(clear, 5000);
    } else if (state === 'stopped') {
      timer = view?.setTimeout(() => {
        pill.classList.add('fade');
        timer = view.setTimeout(clear, 240);
      }, 1800);
    }
  }

  return { show, clear };
}
