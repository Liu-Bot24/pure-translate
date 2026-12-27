import { browser } from 'wxt/browser';
import { getLanguage, LANGUAGES } from '@/lib/languages';
import { t } from '@/lib/i18n';
import type { ImageResponse, TranslateResponse } from '@/lib/messages';
import { engineChoices, engineLabel, imageEngineChoices } from '@/lib/router';
import { engineForScene, type EffectiveSettings } from '@/lib/rules';
import { hasOwnScript, sameText, scriptVerdict } from '@/lib/text-filter';
import { alternateLanguage, joinLines, splitLines } from '@/lib/text-parts';
import { TRANSLATION_TAG } from './model';
import { componentRoot, createOverlay, deepActiveElement, icon, ICONS, isFullscreen, type Overlay } from './overlay';
import type { PlayerBoundary } from './player-boundary';
import { frameAllowed, sendChecked } from './dispatch';
import type { PageTranslator } from './page-translator';
import { renderedSelection, textNodesIn } from './selection-range';
import { replaceSelection, selectForEdit, selectionWriteGuard, slateEditor, trackTyping, typingDelay } from './editor-edit';
import { documentOptedOut, explicitScope, inputScope, plainField, type InputScope } from './source-policy';

type SelectionPolicy = Pick<PageTranslator, 'allowedSelection' | 'selectionContext' | 'allowsImage'>;

const CSS = `
.bar{position:fixed;display:flex;align-items:center;gap:2px;padding:4px;border-radius:12px;background:var(--bg);box-shadow:var(--shadow);}
.bar .translate{font-weight:600;color:var(--accent);}
.bar button{height:28px;display:flex;align-items:center;}
.card{position:fixed;width:380px;max-width:calc(100vw - 16px);max-height:min(70vh,520px);display:flex;flex-direction:column;border-radius:16px;background:var(--bg);box-shadow:var(--shadow);overflow:hidden;}
.head{display:flex;align-items:center;gap:6px;padding:10px 10px 2px 16px;cursor:move;user-select:none;}
.head .title{font-weight:600;}
.head select{margin-left:auto;max-width:130px;}
.head .close{color:var(--muted);padding:6px;}
.body{overflow:auto;padding:8px 16px 14px;}
.source{color:var(--muted);font-size:13px;white-space:pre-line;overflow-wrap:anywhere;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:3;overflow:hidden;cursor:pointer;margin-bottom:10px;}
.source.open{display:block;}
.output{font-size:15px;line-height:1.7;white-space:pre-line;overflow-wrap:anywhere;min-height:1.6em;user-select:text;}
.error{color:var(--danger);font-size:13px;cursor:pointer;}
.thumb{display:block;max-width:100%;max-height:120px;margin:0 auto 10px;border-radius:8px;object-fit:contain;}
.none{color:var(--muted);font-size:13px;}
.foot{display:flex;align-items:center;gap:2px;padding:6px 10px;border-top:1px solid var(--line);}
.foot button{flex:none;display:flex;align-items:center;gap:4px;min-height:26px;font-size:12px;color:var(--muted);white-space:nowrap;}
.foot .replace{margin-left:auto;color:var(--accent);font-weight:600;font-size:13px;}
.foot select{color:var(--muted);min-width:0;max-width:150px;margin-left:4px;}
@media (max-width:300px){.foot{flex-wrap:wrap;}}
`;

const GUTTER = 8;
const PARAGRAPH_SELECTOR = 'p,li,td,th,blockquote,dd,h1,h2,h3,h4,h5,h6,div';
const MAX_AROUND_CHARS = 1000;
/**
 * A card that opened by itself on a selection waits this long before asking for a translation:
 * text is often selected only to be copied, and a click elsewhere right after closes the card
 * before anything was spent.
 */
const AUTO_SETTLE_MS = 400;
/** Moving further than this while holding is a drag of the text, not a hold. */
const HOLD_SLOP_PX = 4;

interface Snapshot {
  text: string;
  /** The paragraph around the selection, which settles what a word means here. */
  around?: () => string | undefined;
  valid: () => boolean;
  editing?: boolean;
  rect: DOMRect | null;
  /** Restores this selection and replaces it; present only where the text can be edited. */
  replace?: (translation: string, current: () => boolean) => void | Promise<void>;
  canReplace?: () => boolean;
  readyIn?: () => number;
}

function activeSelection(): Selection | null {
  return renderedSelection(deepActiveElement() ?? document);
}

/** Only send words that can be traced to permitted nodes in the range.
 * The browser supplies normal line breaks, but can also include other
 * rendered content, such as translated siblings or component internals. */
function selectedText(rendered: string, range: Range, policy: SelectionPolicy, editing: boolean,
  manual: boolean, scope?: InputScope): string {
  let nodes = textNodesIn(range).filter(node => !node.parentElement?.closest(TRANSLATION_TAG));
  if (!policy.allowedSelection(nodes, editing, scope, manual)) {
    if (editing) return '';
    nodes = nodes.filter(node => !omitted(node));
    if (!policy.allowedSelection(nodes, false, undefined, manual)) return '';
  }
  const pieces: string[] = [];
  for (const node of nodes) {
    const parent = node.parentElement;
    const style = parent && getComputedStyle(parent);
    if (!editing && style?.userSelect === 'none') continue;
    let part = node.data.slice(node === range.startContainer ? range.startOffset : 0,
      node === range.endContainer ? range.endOffset : undefined);
    // CSS casing follows the element language, for example Turkish i → İ.
    if (style?.textTransform === 'uppercase' || style?.textTransform === 'lowercase') {
      const lang = parent?.closest('[lang]')?.getAttribute('lang')?.split('-')[0];
      if (lang && /^[a-z]{2,3}$/i.test(lang)) {
        part = style.textTransform === 'uppercase' ? part.toLocaleUpperCase(lang) : part.toLocaleLowerCase(lang);
      }
    }
    pieces.push(part);
  }
  const folded = (s: string) => normalize(s).replace(/\u00ad/g, '').toUpperCase();
  const shown = folded(rendered);
  if (folded(pieces.join('')).replace(/\s/g, '') === shown.replace(/\s/g, '')) return normalize(rendered);
  let offset = 0;
  let result = '';
  for (const piece of pieces) {
    const word = folded(piece);
    if (!word) continue;
    const found = shown.indexOf(word, offset);
    if (found < 0) return '';
    // An inline emphasis boundary can be in the middle of one word.
    if (found > offset && result) result += shown.slice(offset, found).includes('\n') ? '\n' : ' ';
    result += piece.trim();
    offset = found + word.length;
  }
  return normalize(result);
}

/** Permit the prose around a skipped inline decoration or a non-rendered
 * template. Never relax the policy on a visible excluded area or a draft. */
function omitted(node: Text): boolean {
  if (node.parentElement?.closest('code,kbd,samp,var,tt,script,style,[aria-hidden="true" i]')) return true;
  const range = new Range();
  range.selectNodeContents(node);
  return !range.getClientRects().length;
}

function normalize(text: string): string {
  return text
    .replace(/[^\S\n]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function readFieldSelection(field: HTMLInputElement | HTMLTextAreaElement, policy: SelectionPolicy, manual: boolean): Snapshot | null {
  const address = location.href;
  const scope = manual ? inputScope(field) : undefined;
  const allowed = () => location.href === address && plainField(field) && policy.allowedSelection([field], true, scope, manual);
  if (!allowed()) return null;
  const { selectionStart: start, selectionEnd: end } = field;
  if (start === null || end === null || start === end) return null;
  const source = field.value;
  const valid = () => allowed() && field.value === source;
  return {
    valid, editing: true,
    text: normalize(source.slice(start, end)),
    rect: field.getBoundingClientRect(),
    replace: field.readOnly || field.disabled ? undefined : (translation) => {
      if (field.readOnly || field.disabled || !valid()) return;
      field.focus();
      if (deepActiveElement() !== field || !valid()) return;
      field.setSelectionRange(start, end);
      if (document.execCommand('insertText', false, translation)) return;
      field.setRangeText(translation, start, end, 'end');
      field.dispatchEvent(new Event('input', { bubbles: true }));
    },
  };
}

/** Where the selection shows: its lines, or for a text field, which keeps them to itself, the field. */
function selectionArea(): DOMRect[] {
  const active = deepActiveElement();
  if (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) return [active.getBoundingClientRect()];
  const selection = activeSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return [];
  return Array.from(selection.getRangeAt(0).getClientRects());
}

function readSelection(policy: SelectionPolicy, manual: boolean): Snapshot | null {
  const address = location.href;
  const active = deepActiveElement();
  if (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) {
    return readFieldSelection(active, policy, manual);
  }
  const selection = activeSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount !== 1) return null;
  const range = selection.getRangeAt(0);
  const editor = active instanceof HTMLElement && active.isContentEditable ? active : null;
  // Keep the initial editor markers fixed for the later privacy checks.
  const scope = editor && manual ? inputScope(editor) : undefined;
  const saved = range.cloneRange();
  const rendered = selection.toString();
  // A Range tracks the live DOM. Splitting a Text node may put part of an
  // unchanged string in a newly protected subtree while the card is open.
  const permitted = () => {
    if (location.href !== address ||
        (editor && (!editor.isContentEditable || !editor.contains(saved.commonAncestorContainer)))) return '';
    return selectedText(rendered, saved, policy, !!editor, manual, scope);
  };
  const text = permitted();
  if (!text) return null;
  const rects = range.getClientRects();
  const last = rects[rects.length - 1];
  const original = saved.toString();
  const anchor = selection.anchorNode;
  const paragraph = (anchor instanceof Element ? anchor : anchor?.parentElement)?.closest(PARAGRAPH_SELECTOR);
  const valid = () => saved.toString() === original && permitted() === text;
  const canReplace = editor ? selectionWriteGuard(editor, saved) : undefined;
  const writable = () => !!canReplace?.() && valid();
  return {
    text, valid,
    editing: !!editor,
    around: editor || !paragraph ? undefined : () => {
      if (!paragraph.contains(saved.commonAncestorContainer)) return undefined;
      const context = normalize(policy.selectionContext(paragraph, MAX_AROUND_CHARS));
      return context.length > text.length && context.includes(text) ? context : undefined;
    },
    rect: last && last.width + last.height > 0 ? last : null,
    readyIn: editor ? () => typingDelay(editor) : undefined,
    canReplace,
    replace: editor ? async (translation, current) => {
      if (!valid()) return;
      editor.focus();
      if (deepActiveElement() !== editor || !writable()) return;
      const live = activeSelection();
      if (!live) return;
      if (slateEditor(editor)) {
        if (await selectForEdit(live, saved) && current() && slateEditor(editor)) {
          replaceSelection(editor, live, saved, translation, writable);
        }
        return;
      }
      live.removeAllRanges();
      live.addRange(saved);
      replaceSelection(editor, live, saved, translation, writable);
    } : undefined,
  };
}

function showTranslation(output: HTMLElement, value: string, target: string) {
  output.textContent = value;
  const language = getLanguage(target);
  output.lang = language.code;
  output.dir = language.rtl ? 'rtl' : 'auto';
}

function showFailure(output: HTMLElement, message: string | undefined) {
  output.removeAttribute('dir');
  const error = document.createElement('div');
  error.className = 'error';
  error.textContent = t('翻译失败，点击重试：{error}', { error: message ?? t('未知错误') });
  output.replaceChildren(error);
}

function isBlankText(text: string): boolean {
  return !/\p{L}/u.test(text);
}

async function inLanguage(text: string, target: string): Promise<boolean> {
  const verdict = scriptVerdict(text, target);
  if (verdict !== 'unknown') return verdict === 'target';
  try {
    const result = await browser.i18n.detectLanguage(text);
    const top = result.languages[0];
    // As for a paragraph on the page: mixed text in a language with its own script goes by the first guess.
    return (!!result.isReliable || hasOwnScript(target)) && top?.language.split('-')[0] === target.split('-')[0];
  } catch {
    return false;
  }
}

async function speechLanguage(text: string): Promise<string | undefined> {
  try {
    return (await browser.i18n.detectLanguage(text)).languages[0]?.language;
  } catch {
    return undefined;
  }
}

async function copyText(text: string, overlay: Overlay) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    // Frames may be denied the clipboard API; a hidden field still copies.
    const field = document.createElement('textarea');
    field.value = text;
    field.style.cssText = 'position:fixed;opacity:0;';
    overlay.root.appendChild(field);
    field.select();
    document.execCommand('copy');
    field.remove();
  }
}

/** An image only this page can read, as an address the extension can read too. */
async function blobAsDataUrl(src: string, signal: AbortSignal): Promise<string> {
  const blob = await (await fetch(src, { signal })).blob();
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    const abort = () => reader.abort();
    signal.addEventListener('abort', abort, { once: true });
    reader.onloadend = () => signal.removeEventListener('abort', abort);
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = reader.onabort = () => reject(new Error(t('无法读取这张图片')));
    reader.readAsDataURL(blob);
  });
}

function button(className: string, title: string, content: string | SVGSVGElement, onClick: () => void): HTMLButtonElement {
  const el = document.createElement('button');
  el.className = className;
  el.title = title;
  el.append(content);
  // Keeping focus where it is keeps the page's selection alive.
  el.addEventListener('mousedown', (event) => event.preventDefault());
  el.addEventListener('click', event => { if (event.isTrusted) onClick(); });
  return el;
}

export class SelectionTranslator {
  private overlay = createOverlay(CSS);
  private surface = document.createElement('div');
  private bar: HTMLElement | null = null;
  private card: HTMLElement | null = null;
  private imageCard = false;
  private pointer = { x: 0, y: 0 };
  private request = 0;
  /** The request whose answer the card is waiting for, so it can be called off when the card moves on. */
  private sentJob: string | null = null;
  private translation = '';
  private contextImage?: WeakRef<HTMLImageElement | HTMLCanvasElement | HTMLInputElement> | null;
  private contextArea?: WeakRef<HTMLAreaElement>;
  private readController?: AbortController;
  /** What shows was done with during fullscreen; it is taken away on the way out. */
  private leftOver = false;
  /** The left button held down on the selection, waiting to be held long enough. */
  private hold: { timer: number; x: number; y: number } | null = null;

  constructor(
    private settings: EffectiveSettings,
    private readonly guard: PlayerBoundary,
    private readonly policy: SelectionPolicy,
  ) {
    this.surface.className = 'surface';
    this.overlay.root.appendChild(this.surface);
    this.syncListeners();
    // Where a right-click landed: a card opened from the menu shows there.
    window.addEventListener('contextmenu', this.onContextMenu, { capture: true, passive: true });
    // Selection replacement also works when the input shortcut is disabled.
    document.addEventListener('input', trackTyping, { capture: true, passive: true });
  }

  private onContextMenu = (event: MouseEvent) => {
    if (!event.isTrusted) return;
    this.pointer = { x: event.clientX, y: event.clientY };
    // A closed component retargets the event to its host. Only follow the
    // actual hit point, and do not turn a missing inner target into permission.
    let target = event.composedPath().find((node): node is HTMLElement => node instanceof HTMLElement);
    for (let depth = 0; target && depth < 16; depth++) {
      if (target instanceof HTMLImageElement || target instanceof HTMLCanvasElement) break;
      const hit = componentRoot(target)?.elementFromPoint(event.clientX, event.clientY);
      if (!(hit instanceof HTMLElement) || hit === target) break;
      target = hit;
    }
    this.contextArea = undefined;
    if (target instanceof HTMLAreaElement) {
      this.contextArea = new WeakRef(target);
      const map = target.closest('map');
      const root = target.getRootNode();
      const images = map?.name && (root instanceof Document || root instanceof ShadowRoot)
        ? Array.from(root.querySelectorAll<HTMLImageElement>('img[usemap]')).filter(image => {
          if (image.useMap !== '#' + map.name) return false;
          const r = image.getBoundingClientRect();
          return r.left <= event.clientX && event.clientX < r.right && r.top <= event.clientY && event.clientY < r.bottom;
        }) : [];
      target = images.length === 1 ? images[0] : undefined;
    }
    this.contextImage = target instanceof HTMLImageElement || target instanceof HTMLCanvasElement ||
      (target instanceof HTMLInputElement && target.type === 'image') ? new WeakRef(target) : null;
  };

  updateSettings(next: EffectiveSettings) {
    this.settings = next;
    if (!next.imageEngine && this.imageCard) this.closeCard();
    if (next.selectionMode !== 'hold') this.cancelHold();
    if (next.selectionMode !== 'button') this.hideBar();
    this.syncListeners();
  }

  destroy() {
    this.closeAll();
    this.cancelHold();
    this.listen(false);
    window.removeEventListener('contextmenu', this.onContextMenu, { capture: true });
    document.removeEventListener('input', trackTyping, { capture: true });
    this.overlay.remove();
  }

  private listening = false;

  /**
   * The page's clicks, keys and scrolling are only looked at while selecting may show something,
   * or while something shows: a card opened from the menu with selecting switched off still closes.
   */
  private syncListeners() {
    this.listen(this.settings.selectionMode !== 'off' || !!this.card || !!this.bar);
  }

  private listen(on: boolean) {
    if (on === this.listening) return;
    this.listening = on;
    const method = on ? 'addEventListener' : 'removeEventListener';
    window[method]('mouseup', this.onMouseUp as EventListener, { capture: true, passive: true });
    window[method]('mousedown', this.onMouseDown as EventListener, { capture: true, passive: true });
    window[method]('keyup', this.onKeyUp as EventListener, { capture: true, passive: true });
    window[method]('keydown', this.onKeyDown as EventListener, { capture: true, passive: true });
    window[method]('scroll', this.onScroll, { capture: true, passive: true });
    document[method]('fullscreenchange', this.closeAll);
    document[method]('webkitfullscreenchange', this.closeAll);
  }

  /** The selected stretch of page text; null in fields, editable text and players. */
  pageRange(): Range | null {
    if (isFullscreen()) return null;
    const active = deepActiveElement();
    if (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) return null;
    const selection = activeSelection();
    if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;
    const anchor = selection.anchorNode;
    const element = anchor instanceof Element ? anchor : anchor?.parentElement;
    if (element instanceof HTMLElement && element.isContentEditable) return null;
    this.guard.inspect(document);
    if (anchor && this.guard.isInside(anchor)) return null;
    return selection.getRangeAt(0);
  }

  /** A browser-provided string alone cannot prove it is still safe to send. */
  translateCurrent() {
    const current = this.readAllowed();
    if (!current?.text || isBlankText(current.text)) return;
    void this.openCard(current);
  }

  /** A requested paragraph whose selection must remain intact until the user releases it. */
  previewParagraph(text: string, translation: string, valid: () => boolean): (() => void) | undefined {
    const range = this.pageRange();
    if (!range || !valid()) return;
    // The paragraph already has a checked payload. The current selection
    // supplies only the location, never additional words for this card.
    void this.openCard({ text, rect: range.getBoundingClientRect(), valid }, false, translation);
    const card = this.card;
    if (!card) return;
    return () => {
      if (this.card === card) this.closeCard();
    };
  }

  /** From the right-click menu on an image: the text in it, translated, in a card where it was clicked. */
  async translateImage(src: string) {
    const address = location.href;
    // The browser can also provide a source without an img (e.g. canvas).
    // If we saw the real target, bind all retries to that exact element.
    const target = this.contextImage?.deref();
    if (this.contextImage !== undefined && !target) return;
    const area = this.contextArea?.deref();
    if (this.contextArea && !area) return;
    const scope = target && explicitScope(target);
    const valid = () => {
      if (!this.settings.imageEngine || isFullscreen() || location.href !== address) return false;
      if (target instanceof HTMLImageElement && (target.currentSrc || target.src) !== src) return false;
      if (target instanceof HTMLInputElement && (target.type !== 'image' || target.src !== src)) return false;
      // Only the browser-supplied image, never scrape a canvas or form field.
      if (target instanceof HTMLCanvasElement && !/^(?:data:image\/|blob:)/i.test(src)) return false;
      this.guard.inspect(document);
      const root = target?.getRootNode();
      if (root instanceof ShadowRoot) this.guard.inspect(root);
      return this.policy.allowsImage(target ?? null, scope, area);
    };
    const opening = this.request;
    if (!valid() || (window !== window.top && !await frameAllowed(true)) || opening !== this.request || !valid()) return;
    this.hideBar();
    this.closeCard();

    const thumb = document.createElement('img');
    thumb.className = 'thumb';
    thumb.alt = '';
    thumb.src = src;

    const card = this.mountCard(thumb, null, (language, engine, output) => this.readImage(src, language, engine, output, valid));
    card.run();
  }

  private async readImage(src: string, targetLang: string, engine: string, output: HTMLElement, valid: () => boolean) {
    if (!valid()) return this.closeCard();
    this.callOff();
    const ticket = ++this.request;
    const job = `image#${ticket}`;
    this.sentJob = job;
    this.translation = '';
    const spinner = document.createElement('span');
    spinner.className = 'spinner';
    output.replaceChildren(spinner);

    let response: ImageResponse;
    try {
      // The extension cannot open an address that belongs to this page alone.
      let image = src;
      if (src.startsWith('blob:')) {
        this.readController = new AbortController();
        image = await blobAsDataUrl(src, AbortSignal.any([this.readController.signal, AbortSignal.timeout(30_000)]));
      }
      if (ticket !== this.request) return;
      if (!valid()) return this.closeCard();
      response = await sendChecked({ type: 'translateImage', src: image, targetLang, engine, job },
        () => ticket === this.request && valid());
    } catch (error) {
      response = { ok: false, error: (error as Error).message };
    }
    if (this.sentJob === job) this.sentJob = null;
    if (ticket !== this.request) return;
    this.readController = undefined;
    if (isFullscreen()) return this.hush();
    if (!valid() || (!response?.ok && response?.frameBlocked)) return this.closeCard();
    if (response?.ok) {
      const text = response.text.trim();
      this.translation = text;
      if (!text) {
        output.removeAttribute('dir');
        output.replaceChildren(Object.assign(document.createElement('div'), { className: 'none', textContent: t('图片里没有找到文字') }));
        return;
      }
      showTranslation(output, text, targetLang);
    } else {
      showFailure(output, response?.error);
    }
  }

  /** The selection, unless it lies in something we must keep out of. */
  private readAllowed(manual = true): Snapshot | null {
    if (isFullscreen()) return null;
    this.guard.inspect(document);
    const anchor = activeSelection()?.anchorNode;
    if (anchor && this.guard.isInside(anchor)) return null;
    return readSelection(this.policy, manual);
  }

  private onMouseDown = (event: MouseEvent) => {
    if (!event.isTrusted) return;
    this.cancelHold();
    if (this.overlay.contains(event)) return;
    this.hideBar();
    this.closeCard();
    if (this.settings.selectionMode === 'hold') this.startHold(event);
  };

  /**
   * A plain press of the left button on text that was already selected. A double or triple
   * click selects as it goes down, and a modifier means a new tab, a longer or a column selection.
   */
  private startHold(event: MouseEvent) {
    if (event.button !== 0 || event.detail > 1 || event.ctrlKey || event.shiftKey || event.altKey || event.metaKey) return;
    // Wherever selecting shows a card or the button: page text, editable text and text fields. Taken now:
    // letting go clears the selection.
    const snapshot = this.readAllowed();
    if (!snapshot?.text || isBlankText(snapshot.text)) return;
    const { clientX: x, clientY: y } = event;
    const onText = selectionArea().some((r) => x >= r.left - 1 && x <= r.right + 1 && y >= r.top - 1 && y <= r.bottom + 1);
    if (!onText) return;
    const timer = window.setTimeout(() => {
      this.cancelHold();
      // A press beside the selection, which a text field only tells apart this way, has cleared it by now.
      if (this.readAllowed()?.text !== snapshot.text) return;
      this.pointer = { x, y };
      this.swallowNextClick();
      void this.openCard(snapshot);
    }, this.settings.selectionHoldMs);
    this.hold = { timer, x, y };
    window.addEventListener('mousemove', this.onHoldMove, { capture: true, passive: true });
    window.addEventListener('dragstart', this.cancelHold, { capture: true, passive: true });
    window.addEventListener('blur', this.cancelHold);
  }

  private onHoldMove = (event: MouseEvent) => {
    if (!this.hold) return;
    if (Math.abs(event.clientX - this.hold.x) > HOLD_SLOP_PX || Math.abs(event.clientY - this.hold.y) > HOLD_SLOP_PX) this.cancelHold();
  };

  private cancelHold = () => {
    if (!this.hold) return;
    clearTimeout(this.hold.timer);
    this.hold = null;
    window.removeEventListener('mousemove', this.onHoldMove, { capture: true });
    window.removeEventListener('dragstart', this.cancelHold, { capture: true });
    window.removeEventListener('blur', this.cancelHold);
  };

  /**
   * Letting go after a hold would also click what lies under the text: a link would be followed.
   * Only that one click is kept from the page.
   */
  private swallowNextClick() {
    const swallow = (event: MouseEvent) => {
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    const done = () => {
      window.removeEventListener('click', swallow, { capture: true });
      window.removeEventListener('mouseup', release, { capture: true });
      window.removeEventListener('mousedown', done, { capture: true });
    };
    // The click comes straight after the button is let go, before anything waiting on a timer.
    const release = () => setTimeout(done, 0);
    window.addEventListener('click', swallow, { capture: true });
    window.addEventListener('mouseup', release, { capture: true, passive: true });
    window.addEventListener('mousedown', done, { capture: true, passive: true });
  }

  private onMouseUp = (event: MouseEvent) => {
    if (!event.isTrusted) return;
    this.cancelHold();
    if (this.overlay.contains(event) || event.button !== 0) return;
    this.pointer = { x: event.clientX, y: event.clientY };
    // The selection settles only after the event has run its course.
    setTimeout(this.onSelectionSettled, 0);
  };

  private onKeyUp = (event: KeyboardEvent) => {
    if (!event.isTrusted) return;
    if (this.overlay.contains(event)) return;
    const selecting = event.key === 'Shift' || (event.key === 'a' && (event.ctrlKey || event.metaKey));
    if (selecting) setTimeout(this.onSelectionSettled, 0);
  };

  private onKeyDown = (event: KeyboardEvent) => {
    this.cancelHold();
    if (event.key === 'Escape') this.closeAll();
  };

  private onScroll = () => {
    this.cancelHold();
    this.hideBar();
  };

  /** Takes the bar and the card away. During fullscreen they only go quiet: nodes leave on the way out. */
  closeAll = () => {
    if (isFullscreen()) return this.hush();
    if (this.leftOver) this.surface.hidden = false;
    this.leftOver = false;
    this.hideBar();
    this.closeCard();
  };

  /** In a frame: the fullscreen elsewhere in the tab has ended. */
  leftFullscreen() {
    if (this.leftOver) this.closeAll();
  }

  private hush() {
    if (!this.bar && !this.card) return;
    this.leftOver = true;
    // A surrounding frame can enter fullscreen without changing this
    // document's :fullscreen state. Hide only our private shadow contents.
    this.surface.hidden = true;
    this.request++;
    this.callOff();
    speechSynthesis.cancel();
  }

  private onSelectionSettled = () => {
    if (this.settings.selectionMode === 'off' || this.card) return;
    let snapshot = this.readAllowed(this.settings.selectionMode === 'button');
    if (!snapshot && this.settings.selectionMode === 'auto') {
      // Editing a draft still requires a click, even when ordinary
      // page selections translate automatically.
      const manual = this.readAllowed(true);
      if (manual?.editing) snapshot = manual;
    }
    if (!snapshot?.text || isBlankText(snapshot.text)) {
      this.hideBar();
      return;
    }
    // Selecting a draft to copy it is not permission to send it.
    if (this.settings.selectionMode === 'auto' && !snapshot.editing && !documentOptedOut()) void this.openCard(snapshot, true);
    else if (this.settings.selectionMode === 'auto' || this.settings.selectionMode === 'button') this.showBar(snapshot);
  };

  private anchorRect(snapshot: Snapshot | null): DOMRect {
    if (snapshot?.rect) return snapshot.rect;
    if (this.pointer.x || this.pointer.y) return new DOMRect(this.pointer.x, this.pointer.y, 0, 0);
    return new DOMRect(window.innerWidth / 2, window.innerHeight / 3, 0, 0);
  }

  private position(el: HTMLElement, anchor: DOMRect) {
    const { width, height } = el.getBoundingClientRect();
    const left = Math.min(Math.max(GUTTER, anchor.right - width / 2), window.innerWidth - width - GUTTER);
    const below = anchor.bottom + GUTTER;
    const top = below + height + GUTTER <= window.innerHeight ? below : Math.max(GUTTER, anchor.top - height - GUTTER);
    el.style.left = `${Math.max(GUTTER, left)}px`;
    el.style.top = `${top}px`;
  }

  private keepInView(el: HTMLElement) {
    const { top, height } = el.getBoundingClientRect();
    const lowest = window.innerHeight - height - GUTTER;
    if (top > lowest) el.style.top = `${Math.max(GUTTER, lowest)}px`;
  }

  private showBar(snapshot: Snapshot) {
    this.hideBar();
    const bar = document.createElement('div');
    bar.className = 'bar';
    bar.append(
      button('translate', t('翻译^action'), t('译^bar'), () => this.openCard(snapshot)),
      button('speak', t('朗读'), icon(ICONS.speak), () => void this.speak(snapshot.text)),
    );
    this.bar = bar;
    this.overlay.attach();
    this.surface.appendChild(bar);
    this.position(bar, this.anchorRect(snapshot));
    this.syncListeners();
  }

  private hideBar() {
    if (isFullscreen()) return this.hush();
    this.bar?.remove();
    this.bar = null;
    this.syncListeners();
  }

  private closeCard() {
    if (!this.card) return;
    if (isFullscreen()) return this.hush();
    this.card.remove();
    this.card = null;
    this.imageCard = false;
    this.request++;
    this.callOff();
    speechSynthesis.cancel();
    this.syncListeners();
  }

  /** An answer nobody will see: if the request has not gone out yet, it never does. */
  private callOff() {
    this.readController?.abort();
    this.readController = undefined;
    const job = this.sentJob;
    this.sentJob = null;
    if (!job) return;
    try {
      void browser.runtime.sendMessage({ type: 'cancelRequests', job }).catch(() => undefined);
    } catch {
      // The extension is gone, and so is what it had queued.
    }
  }

  private mountCard(source: HTMLElement, snapshot: Snapshot | null,
    translate: (language: string, engine: string, output: HTMLElement) => Promise<void>, initialEngine?: string) {
    const output = document.createElement('div');
    output.className = 'output';

    const language = document.createElement('select');
    language.title = t('翻译成');
    language.append(...LANGUAGES.map((lang) => new Option(lang.label, lang.code)));

    let target = this.settings.targetLang;
    const setLanguage = (value: string) => {
      target = value;
      language.value = value;
    };
    setLanguage(target);

    const title = document.createElement('span');
    title.className = 'title';
    title.textContent = snapshot ? t('翻译^action') : t('翻译图片');
    const head = document.createElement('div');
    head.className = 'head';
    head.append(title, language, button('close', t('关闭^close'), icon(ICONS.close), () => this.closeCard()));
    this.makeDraggable(head);

    const body = document.createElement('div');
    body.className = 'body';
    body.append(source, output);

    const foot = document.createElement('div');
    foot.className = 'foot';
    if (snapshot) foot.append(button('speak-source', t('朗读原文'), icon(ICONS.speak), () => void this.speak(snapshot.text)));
    foot.append(
      button('copy', t('复制译文'), icon(ICONS.copy), () => {
        if (this.translation) void copyText(this.translation, this.overlay);
      }),
      button('speak-output', t('朗读译文'), t('朗读译文^button'), () => {
        if (this.translation) void this.speak(this.translation, target);
      }),
    );
    const engine = document.createElement('select');
    engine.title = t('翻译服务');
    engine.className = 'engine';
    const choices = snapshot ? engineChoices(this.settings) : imageEngineChoices(this.settings);
    engine.append(...choices.map(({ ref, label }) => new Option(label, ref)));
    const chosen = initialEngine ?? (snapshot ? engineForScene(this.settings, 'selection') : this.settings.imageEngine);
    // A service still chosen but switched off is shown as such, not as an empty picker.
    if (![...engine.options].some((option) => option.value === chosen)) engine.append(new Option(engineLabel(this.settings, chosen), chosen));
    let service = chosen;
    engine.value = service;
    foot.append(engine);
    if (snapshot?.replace && snapshot.canReplace?.() !== false) {
      // Wait before enabling the existing action. Never close a card and
      // schedule a write into a selection the user is already editing again.
      const replace = button('replace', t('用译文替换选中的文字'), t('替换'), async () => {
        if (!this.translation || isFullscreen() || this.card !== card || snapshot.readyIn?.()) return;
        if (snapshot.canReplace?.() === false) {
          replace.remove();
          return;
        }
        const ticket = this.request;
        const current = () => this.card === card && ticket === this.request && !isFullscreen();
        replace.disabled = true;
        await snapshot.replace?.(this.translation, current);
        if (current()) this.closeCard();
      });
      const sync = () => {
        const delay = snapshot.readyIn?.() ?? 0;
        replace.disabled = delay > 0;
        if (delay) window.setTimeout(() => { if (this.card === card) sync(); }, delay);
      };
      sync();
      foot.append(replace);
    }

    const card = document.createElement('div');
    card.className = 'card';
    card.append(head, body, foot);
    this.card = card;
    this.imageCard = !snapshot;
    this.syncListeners();
    this.overlay.attach();
    this.surface.appendChild(card);
    this.position(card, this.anchorRect(snapshot));
    // It grows as the answer comes: the buttons at its foot stay in the window.
    new ResizeObserver(() => {
      if (this.card === card) this.keepInView(card);
    }).observe(card);

    // The page can change the pickers in an open shadow tree. A different
    // picker changing, a retry or the initial delay must not adopt that value.
    const run = () => {
      language.value = target;
      engine.value = service;
      void translate(target, service, output);
    };
    const bind = (picker: HTMLSelectElement, select: (value: string) => void) => {
      const values = new Map([...picker.options].map(option => [option, option.value]));
      picker.addEventListener('change', event => {
        const option = picker.selectedOptions[0];
        if (!event.isTrusted || !option || values.get(option) !== option.value) return;
        select(option.value);
        run();
      });
    };
    bind(language, value => { target = value; });
    bind(engine, value => { service = value; });
    output.addEventListener('click', event => {
      if (event.isTrusted && output.querySelector('.error')) run();
    });
    return { card, setLanguage, output, run };
  }

  /** auto: opened by the selection itself rather than asked for. */
  private async openCard(snapshot: Snapshot, auto = false, preview?: string) {
    if (isFullscreen()) return;
    this.hideBar();
    this.closeCard();
    const ticket = this.request;
    if (auto) {
      const valid = snapshot.valid;
      snapshot = { ...snapshot, valid: () => valid() && !documentOptedOut() && this.settings.selectionMode === 'auto' };
    }
    // The page the text was taken from, before anything here waits.
    const address = location.href;

    const source = document.createElement('div');
    source.className = 'source';
    source.textContent = snapshot.text;
    source.title = t('展开或收起原文');
    source.addEventListener('click', () => source.classList.toggle('open'));

    const { card, setLanguage, output, run } = this.mountCard(source, snapshot, (lang, engine, element) =>
      this.translate(snapshot, lang, engine, element, auto), preview === undefined ? undefined : this.settings.pageEngine);

    const target = this.settings.targetLang;
    if (preview !== undefined) {
      setLanguage(target);
      this.translation = preview;
      showTranslation(output, preview, target);
      return;
    }
    const flip = await inLanguage(snapshot.text, target);
    if (ticket !== this.request || this.card !== card) return;
    setLanguage(flip ? alternateLanguage(target) : target);
    if (auto) {
      output.replaceChildren(Object.assign(document.createElement('span'), { className: 'spinner' }));
      await new Promise((resolve) => setTimeout(resolve, AUTO_SETTLE_MS));
      if (ticket !== this.request || this.card !== card) return;
      // The site moved to another page meanwhile, which may go by other rules: not asked by itself.
      if (location.href !== address || documentOptedOut() || this.settings.selectionMode !== 'auto' ||
          this.readAllowed(false)?.text !== snapshot.text || !snapshot.valid()) {
        this.closeCard();
        return;
      }
    }
    run();
  }

  private async translate(snapshot: Snapshot, targetLang: string, engine: string, output: HTMLElement, auto: boolean) {
    if (isFullscreen()) return;
    if (!snapshot.valid()) return this.closeCard();
    const { text } = snapshot;
    const around = snapshot.around?.();
    // A new language or service for the same card: the answer to the earlier choice is not wanted.
    this.callOff();
    const ticket = ++this.request;
    const job = `card#${ticket}`;
    this.sentJob = job;
    this.translation = '';
    const spinner = document.createElement('span');
    spinner.className = 'spinner';
    output.replaceChildren(spinner);

    const { parts, lines } = splitLines(text);
    let response: TranslateResponse;
    try {
      const request = { type: 'translate', texts: lines, scene: 'selection', targetLang, engine, job } as const;
      const valid = () => ticket === this.request && !isFullscreen() && snapshot.valid();
      let lostContext = false;
      let authorized = false;
      response = await sendChecked({ ...request, around }, () => {
        if (!valid()) return false;
        if (around && snapshot.around?.() !== around) {
          lostContext = true;
          return false;
        }
        authorized = true;
        return true;
      }, !auto);
      // A changing timestamp can invalidate the optional paragraph while
      // queued. Only retry if no previous send was authorized, and include
      // neither the old nor the new surrounding text.
      if (lostContext && !authorized && response && !response.ok && !response.frameBlocked && valid()) {
        response = await sendChecked(request, valid, !auto);
      }
    } catch (error) {
      response = { ok: false, error: (error as Error).message };
    }
    if (this.sentJob === job) this.sentJob = null;
    if (ticket !== this.request) return;
    if (isFullscreen()) return this.hush();
    if (!snapshot.valid() || (response && !response.ok && response.frameBlocked)) return this.closeCard();
    if (response?.ok) {
      const translated = joinLines(parts, lines, response.translations);
      this.translation = translated;
      showTranslation(output, sameText(translated, text) ? t('{text}（与原文相同）', { text: translated }) : translated, targetLang);
    } else {
      showFailure(output, response?.error);
    }
  }

  private async speak(text: string, lang?: string) {
    if (speechSynthesis.speaking) {
      speechSynthesis.cancel();
      return;
    }
    const utterance = new SpeechSynthesisUtterance(text);
    const resolved = lang ?? (await speechLanguage(text));
    if (resolved) utterance.lang = resolved;
    speechSynthesis.speak(utterance);
  }

  private makeDraggable(handle: HTMLElement) {
    handle.addEventListener('pointerdown', (event) => {
      if (event.target !== handle && !(event.target as Element).classList.contains('title')) return;
      const card = this.card;
      if (!card) return;
      const rect = card.getBoundingClientRect();
      const dx = event.clientX - rect.left;
      const dy = event.clientY - rect.top;
      handle.setPointerCapture(event.pointerId);
      const move = (e: PointerEvent) => {
        card.style.left = `${Math.min(Math.max(0, e.clientX - dx), window.innerWidth - rect.width)}px`;
        card.style.top = `${Math.min(Math.max(0, e.clientY - dy), window.innerHeight - 40)}px`;
      };
      const up = () => {
        handle.removeEventListener('pointermove', move);
        handle.removeEventListener('pointerup', up);
        handle.removeEventListener('pointercancel', up);
        handle.removeEventListener('lostpointercapture', up);
      };
      handle.addEventListener('pointermove', move);
      handle.addEventListener('pointerup', up);
      handle.addEventListener('pointercancel', up);
      handle.addEventListener('lostpointercapture', up);
    });
  }
}
