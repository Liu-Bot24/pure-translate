import { t } from '@/lib/i18n';
import { retryChoices } from '@/lib/router';
import type { Settings } from '@/lib/settings';
import { createOverlay, isFullscreen } from './overlay';

const CSS = `
.picker{position:fixed;display:flex;flex-direction:column;width:min(272px,100vw - 16px);
  padding:5px;background:var(--bg);border-radius:12px;box-shadow:var(--shadow);text-align:left;}
.hint{margin:0 7px 4px;padding:6px 0 9px;border-bottom:1px solid var(--line);
  color:var(--muted);font-size:12px;line-height:1.4;overflow-wrap:anywhere;}
.options{overflow-y:auto;overscroll-behavior:contain;scrollbar-width:thin;}
.options button{display:block;width:100%;min-height:32px;padding:6px 9px;text-align:left;
  font-size:13px;line-height:1.45;overflow-wrap:anywhere;}
.options button:is(:hover,:focus-visible){background:var(--hover);color:var(--accent);}
.options button:focus-visible{outline:2px solid var(--accent);outline-offset:-2px;}
`;

let active: { anchor: HTMLElement; close: () => void } | undefined;

/** Open only on an explicit user action. The page must not be able to
 * enumerate configured services or change which option sends the text. */
export function chooseRetry(anchor: HTMLElement, settings: Settings, count: number, run: (ref: string) => void) {
  const previous = active?.anchor;
  active?.close();
  if (anchor === previous || !anchor.isConnected || isFullscreen()) return;
  const choices = retryChoices(settings);
  if (!choices.length) return;

  const popup = location.protocol === 'chrome-extension:';
  const overlay = createOverlay(CSS, popup ? 'open' : 'closed');
  const panel = document.createElement('div');
  panel.className = 'surface picker';
  if (popup) {
    const root = getComputedStyle(document.documentElement);
    for (const [key, token] of Object.entries({
      bg: 'raised', fg: 'fg', line: 'line-strong', hover: 'surface-2', accent: 'accent', muted: 'muted', shadow: 'shadow-lg',
    })) panel.style.setProperty('--' + key, root.getPropertyValue('--' + token));
  }
  const hint = document.createElement('div');
  hint.className = 'hint';
  hint.textContent = count === 1 ? t('只重试这一段，不更改默认模型') :
    t('只重试失败的 {n} 段，不更改默认模型', { n: count });
  const list = document.createElement('div');
  list.className = 'options';
  list.setAttribute('role', 'menu');
  list.setAttribute('aria-label', t('换模型重试'));
  panel.append(hint, list);

  const controller = new AbortController();
  const { signal } = controller;
  const close = () => {
    if (signal.aborted) return;
    controller.abort();
    watch.disconnect();
    overlay.remove();
    anchor.setAttribute('aria-expanded', 'false');
    active = undefined;
  };
  const watch = new ResizeObserver(() => {
    if (!anchor.isConnected || !anchor.getClientRects().length) close();
  });
  const buttons = choices.map(({ label, ref }) => {
    const option = document.createElement('button');
    option.type = 'button';
    option.setAttribute('role', 'menuitem');
    option.tabIndex = -1;
    option.textContent = label;
    option.addEventListener('click', e => {
      if (!e.isTrusted || signal.aborted || isFullscreen() || !anchor.isConnected || !option.isConnected) return;
      close();
      run(ref);
    });
    list.appendChild(option);
    return option;
  });

  const bounds = anchor.getBoundingClientRect();
  anchor.setAttribute('aria-expanded', 'true');
  active = { anchor, close };
  overlay.root.appendChild(panel);
  overlay.attach();
  const below = innerHeight - bounds.bottom - 14;
  const above = bounds.top - 14;
  const up = below < Math.min(296, panel.offsetHeight) && above > below;
  panel.style.maxHeight = Math.max(0, Math.min(296, up ? above : below)) + 'px';
  panel.style.left = Math.max(8, Math.min(bounds.left, innerWidth - panel.offsetWidth - 8)) + 'px';
  panel.style.top = (up ? bounds.top - panel.offsetHeight - 6 : bounds.bottom + 6) + 'px';
  watch.observe(anchor);
  const outside = (event: Event) => {
    if (!overlay.contains(event) && !event.composedPath().includes(anchor)) close();
  };
  document.addEventListener('pointerdown', outside, { signal, capture: true });
  document.addEventListener('focusin', outside, { signal, capture: true });
  // Focusing the trigger can scroll it into view before the click, with
  // the scroll event delivered afterwards. Dismiss only if it moved.
  document.addEventListener('scroll', () => {
    const now = anchor.getBoundingClientRect();
    if (now.left !== bounds.left || now.top !== bounds.top) close();
  }, { signal, capture: true });
  document.addEventListener('fullscreenchange', close, { signal });
  document.addEventListener('visibilitychange', close, { signal });
  window.addEventListener('blur', close, { signal });
  window.addEventListener('resize', close, { signal });
  panel.addEventListener('keydown', e => {
    if (e.key === 'Escape' || e.key === 'Tab') {
      if (e.key === 'Escape') e.preventDefault();
      close();
      anchor.focus({ preventScroll: true });
      return;
    }
    const i = buttons.indexOf(overlay.root.activeElement as HTMLButtonElement);
    const n = buttons.length;
    const index = e.key === 'ArrowDown' ? (i + 1) % n : e.key === 'ArrowUp' ? (i + n - 1) % n :
      e.key === 'Home' ? 0 : e.key === 'End' ? n - 1 : -1;
    if (index < 0) return;
    e.preventDefault();
    buttons[index]!.focus();
  });
  buttons[0]!.focus({ preventScroll: true });
}
