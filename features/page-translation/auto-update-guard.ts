// 自动补翻限制
export const AUTO_UPDATE_REQUEST_LIMIT = 5;
export const READING_ACTIVE_MS = 1500;

export type AutoUpdateChoice = 'continue' | 'stop';
export type AutoUpdateState = { used: number; stopped: boolean; readingAt?: number };
export interface AutoUpdateCopy {
  name: string;
  message: string;
  continueLabel: string;
  stopLabel: string;
  icon: string;
}

export function createAutoUpdateGuard(
  load: () => Promise<AutoUpdateState | undefined>,
  save: (state: AutoUpdateState) => Promise<void>,
  limit = AUTO_UPDATE_REQUEST_LIMIT,
) {
  let state: AutoUpdateState | undefined;
  let pending = Promise.resolve();

  function change<T>(operation: (current: AutoUpdateState) => Promise<T>): Promise<T> {
    const task = pending.then(async () => {
      state ??= await load() ?? { used: 0, stopped: false };
      return operation(state);
    });
    pending = task.then(() => undefined, () => undefined);
    return task;
  }

  async function write(next: AutoUpdateState) {
    await save(next);
    state = next;
  }

  function isReading(current: AutoUpdateState) {
    const age = Date.now() - (current.readingAt ?? 0);
    return age >= 0 && age < READING_ACTIVE_MS;
  }

  return {
    recordReadingProgress: (at: number) => change(async current => {
      const age = Date.now() - at;
      if (current.stopped || !Number.isFinite(at) || age < 0 || age >= READING_ACTIVE_MS) return false;
      if (at <= (current.readingAt ?? 0)) return true;
      await write({ ...current, used: 0, readingAt: at });
      return true;
    }),
    check: () => change(async current => current.stopped ? 'stopped' as const : !isReading(current) && current.used >= limit ? 'paused' as const : 'allowed' as const),
    charge: () => change(async current => {
      if (current.stopped) return false;
      if (isReading(current)) return true;
      if (current.used >= limit) return false;
      await write({ ...current, used: current.used + 1 });
      return true;
    }),
    choose: (choice: AutoUpdateChoice) => change(async current => {
      if (current.stopped) return choice === 'stop';
      if (choice === 'stop') {
        await write({ ...current, stopped: true });
        return true;
      }
      if (current.used < limit) return true;
      await write({ used: 0, stopped: false });
      return true;
    }),
  };
}

export type AutoUpdateGuard = ReturnType<typeof createAutoUpdateGuard>;

export function createAutoUpdatePrompt(document: Document, choose: (choice: AutoUpdateChoice) => boolean) {
  let host: HTMLElement | undefined;
  let buttons: HTMLButtonElement[] = [];

  function clear() {
    host?.remove();
    host = undefined;
    buttons = [];
  }

  function show(copy: AutoUpdateCopy) {
    if (host?.isConnected || !document.body) return;
    host = document.createElement('div');
    host.setAttribute('data-wuji-page-translation', '');
    host.setAttribute('translate', 'no');
    host.style.cssText = 'all:initial!important;position:fixed!important;top:16px!important;left:50%!important;transform:translateX(-50%)!important;z-index:2147483647!important;width:min(440px,calc(100vw - 24px))!important';
    const root = host.attachShadow({ mode: 'closed' });
    const styles = document.createElement('style');
    styles.textContent = `
      section{box-sizing:border-box;padding:16px;border:1px solid #e3e4e7;border-radius:12px;background:#fff;color:#202124;box-shadow:0 4px 16px #20212420;font:14px/1.5 system-ui,sans-serif}
      header,footer{display:flex;align-items:center;gap:8px} img{width:24px;height:24px} p{margin:10px 0 14px}
      footer{justify-content:flex-end;flex-wrap:wrap} button{font:inherit;padding:6px 10px;border:1px solid #e3e4e7;border-radius:6px;background:#fff;color:#202124;cursor:pointer}
      button:last-child{background:#202124;color:#fff;border-color:#202124} button:focus-visible{outline:2px solid #4860b7;outline-offset:2px}
    `;
    const panel = document.createElement('section');
    panel.setAttribute('role', 'region');
    panel.setAttribute('aria-label', copy.name);
    const header = document.createElement('header');
    const icon = document.createElement('img');
    icon.src = copy.icon;
    icon.alt = '';
    const name = document.createElement('strong');
    name.textContent = copy.name;
    header.append(icon, name);
    const message = document.createElement('p');
    message.setAttribute('role', 'status');
    message.textContent = copy.message;
    const actions = document.createElement('footer');
    for (const [choice, label] of [['stop', copy.stopLabel], ['continue', copy.continueLabel]] as const) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = label;
      button.addEventListener('click', event => {
        if (event.isTrusted && choose(choice)) buttons.forEach(button => { button.disabled = true; });
      });
      buttons.push(button);
      actions.append(button);
    }
    panel.append(header, message, actions);
    root.append(styles, panel);
    document.body.append(host);
  }

  return { show, clear, retry: () => buttons.forEach(button => { button.disabled = false; }) };
}
