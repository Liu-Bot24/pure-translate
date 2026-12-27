/** Host of our own floating UI. It sits on <html>, so it can never land inside a video player. */
export const OVERLAY_TAG = 'pt-overlay';

/**
 * Set in frames. A document only knows of fullscreen elements of its own: when the page around
 * a frame, or another frame, goes fullscreen, this one is told so through the top frame.
 */
let elsewhereFullscreen = false;

export function setFullscreenElsewhere(on: boolean): void {
  elsewhereFullscreen = on;
}

export function isFullscreenElsewhere(): boolean {
  return elsewhereFullscreen;
}

let around: Document[] | undefined;

/** The documents around this one that it may read: they know of a fullscreen before any message arrives. */
export function readableAround(): readonly Document[] {
  if (around) return around;
  around = [];
  for (let frame: Window = window; frame !== frame.parent; frame = frame.parent) {
    try {
      around.push(frame.parent.document);
    } catch {
      break;
    }
  }
  return around;
}

const hasFullscreen = (doc: Document): boolean =>
  !!(doc.fullscreenElement ?? (doc as Document & { webkitFullscreenElement?: Element | null }).webkitFullscreenElement);

/** Whether anything in the tab is fullscreen, as far as this document knows. */
export function isFullscreen(): boolean {
  return elsewhereFullscreen || hasFullscreen(document) || readableAround().some(hasFullscreen);
}

/** The browser permits extensions to resolve focused controls and image
 * context-menu targets inside components, even when their roots are closed. */
export function componentRoot(element: HTMLElement): ShadowRoot | null {
  try {
    const dom = (globalThis as { chrome?: { dom?: { openOrClosedShadowRoot?(element: Element): ShadowRoot | null } } }).chrome?.dom;
    return element.shadowRoot ?? dom?.openOrClosedShadowRoot?.(element) ?? null;
  } catch {
    // The old script may be on its last event while the extension reloads.
    return null;
  }
}

export function deepActiveElement(): Element | null {
  let active = document.activeElement;
  for (;;) {
    const root = active instanceof HTMLElement ? componentRoot(active) : null;
    if (!root?.activeElement) return active;
    active = root.activeElement;
  }
}

// Some sites hide :not(:defined) while their components load. These rules
// live inside our own shadow root. Never register names in the page, reveal
// a hidden document or override the dock's own video/fullscreen gate.
export const OVERLAY_CSS = `
:host{all:initial;position:fixed;top:0;left:0;width:0;height:0;z-index:2147483647;visibility:inherit;}
:host(:not(:defined,[hidden],[inert],[aria-hidden="true" i],
    [style*="visibility" i],[style*="display" i],[style*="opacity" i],[style*="pointer-events" i],
    [style*="transform" i],[style*="clip" i],[style*="scale" i],[style*="filter" i])){
  all:initial!important;position:fixed!important;top:0!important;left:0!important;
  width:0!important;height:0!important;z-index:2147483647!important;
  visibility:inherit!important;pointer-events:inherit!important;
}
:host([hidden]),:host([inert]),:host([aria-hidden="true" i]),:host-context(:fullscreen){display:none!important;}
*{box-sizing:border-box;}
.surface{--bg:#fff;--fg:#191c22;--muted:#5f6673;--line:#edeff2;--hover:#f1f3f6;--accent:#2563eb;--fill:#2563eb;--danger:#c4281c;--shadow:0 0 0 1px rgba(16,24,40,.06),0 8px 28px rgba(16,24,40,.14);color-scheme:light;
  font:14px/1.6 'Segoe UI Variable Text','Segoe UI',system-ui,-apple-system,'PingFang SC','Microsoft YaHei UI','Microsoft YaHei',sans-serif;color:var(--fg);}
@media (prefers-color-scheme:dark){.surface{--bg:#25282e;--fg:#e8eaee;--muted:#a0a7b4;--line:#353a43;--hover:#30343c;--accent:#8ab0ff;--fill:#3268d8;--danger:#f87171;--shadow:0 0 0 1px rgba(255,255,255,.12),0 8px 28px rgba(0,0,0,.45);color-scheme:dark;}}
button,select{font:inherit;color:inherit;}
select{border:0;border-radius:8px;background:var(--hover);height:26px;padding:0 6px;font-size:12px;cursor:pointer;}
option{background:var(--bg);color:var(--fg);}
button{border:0;background:none;cursor:pointer;border-radius:8px;padding:2px 8px;transition:background .15s;}
button:hover{background:var(--hover);}
button svg{width:16px;height:16px;display:block;fill:currentColor;}
.spinner{display:inline-block;width:14px;height:14px;border:2px solid currentColor;border-right-color:transparent;border-radius:50%;opacity:.5;animation:spin .8s linear infinite;vertical-align:-2px;}
@keyframes spin{to{transform:rotate(360deg)}}
`;

export interface Overlay {
  root: ShadowRoot;
  /** Puts the host back on the page; sites sometimes clear what they do not know. */
  attach(): void;
  remove(): void;
  contains(event: Event): boolean;
}

export function createOverlay(css: string, mode: ShadowRootMode = 'open'): Overlay {
  const host = document.createElement(OVERLAY_TAG);
  const root = host.attachShadow({ mode });
  const style = document.createElement('style');
  style.textContent = OVERLAY_CSS + css;
  root.appendChild(style);
  // Events on our own UI are not the page's business.
  for (const type of ['mousedown', 'mouseup', 'click', 'pointerdown', 'pointerup', 'keydown', 'keyup']) {
    host.addEventListener(type, (event) => event.stopPropagation());
  }
  return {
    root,
    attach() {
      if (!host.isConnected) document.documentElement.appendChild(host);
    },
    remove() {
      host.remove();
    },
    contains: (event) => event.composedPath().includes(host),
  };
}

export function icon(path: string): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  const shape = document.createElementNS(ns, 'path');
  shape.setAttribute('d', path);
  svg.appendChild(shape);
  return svg;
}

export const ICONS = {
  speak: 'M3 9v6h4l5 4V5L7 9H3zm13 3a4 4 0 0 0-2-3.5v7a4 4 0 0 0 2-3.5zm-2-8v2a7 7 0 0 1 0 12v2a9 9 0 0 0 0-16z',
  copy: 'M16 1H4a2 2 0 0 0-2 2v14h2V3h12V1zm3 4H8a2 2 0 0 0-2 2v14c0 1.1.9 2 2 2h11a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2zm0 16H8V7h11v14z',
  close: 'M19 6.4 17.6 5 12 10.6 6.4 5 5 6.4 10.6 12 5 17.6 6.4 19l5.6-5.6 5.6 5.6 1.4-1.4-5.6-5.6z',
  settings: 'M19.4 13a7.5 7.5 0 0 0 0-2l2.1-1.6-2-3.4-2.5 1a7.3 7.3 0 0 0-1.7-1L15 3.3h-4l-.4 2.7a7.3 7.3 0 0 0-1.7 1l-2.5-1-2 3.4L6.6 11a7.5 7.5 0 0 0 0 2l-2.1 1.6 2 3.4 2.5-1c.5.4 1.1.7 1.7 1l.4 2.7h4l.4-2.7c.6-.3 1.2-.6 1.7-1l2.5 1 2-3.4-2.1-1.6zM13 15.5a3.5 3.5 0 1 1 0-7 3.5 3.5 0 0 1 0 7z',
};
