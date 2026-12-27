import { browser } from 'wxt/browser';
import { sendChecked } from './dispatch';
import type { PageTranslator } from './page-translator';
import { inputScope, plainField, type InputScope } from './source-policy';
import { selectionFor, textNodesIn } from './selection-range';
import {
  EDITING_EDGE, EMBEDDED, READ_ONLY, holdsRange, replaceSelection, selectForEdit, slateEditor, typingDelay,
} from './editor-edit';
import { t } from '@/lib/i18n';
import type { TranslateResponse } from '@/lib/messages';
import type { EffectiveSettings } from '@/lib/rules';
import { pressedShortcut, shortcutProblem } from '@/lib/shortcut';
import { joinLines, splitLines } from '@/lib/text-parts';
import { createOverlay, deepActiveElement, isFullscreen } from './overlay';

const CSS = `
.toast{position:fixed;display:flex;align-items:center;gap:6px;max-width:320px;padding:6px 12px;border-radius:12px;background:var(--bg);box-shadow:var(--shadow);font-size:13px;}
.toast.error{color:var(--danger);}
`;

const ERROR_TOAST_MS = 4000;
let nextInputJob = 0;
const IS_MAC = /Mac/i.test(navigator.userAgent);

interface Target {
  element: HTMLElement;
  nodes(): Node[];
  read(): string;
  prepare?(valid: () => boolean): Promise<boolean>;
  write(translation: string, valid: () => boolean): void;
}

function fieldTarget(field: HTMLInputElement | HTMLTextAreaElement): Target {
  return {
    element: field,
    nodes: () => [field],
    read: () => field.value,
    write: (translation) => {
      field.focus();
      field.select();
      if (document.execCommand('insertText', false, translation)) return;
      field.value = translation;
      field.dispatchEvent(new Event('input', { bubbles: true }));
    },
  };
}

/** Only the paragraph at the caret: a mail draft also holds a signature and quoted text. */
function editableTarget(element: HTMLElement): Target | null {
  const selection = selectionFor(element);
  if (!selection?.rangeCount || !selection.isCollapsed) return null;
  const caret = selection.getRangeAt(0).cloneRange();
  selection.modify('extend', 'backward', 'paragraphboundary');
  const range = selection.getRangeAt(0).cloneRange();
  selection.removeAllRanges();
  selection.addRange(caret);
  // The caret may be anywhere in it: what follows up to the paragraph's end is part of it too.
  selection.modify('extend', 'forward', 'paragraphboundary');
  const ahead = selection.getRangeAt(0);
  range.setEnd(ahead.endContainer, ahead.endOffset);
  selection.removeAllRanges();
  selection.addRange(caret);
  if (!element.contains(range.commonAncestorContainer)) return null;
  // Mentions and attachments are editing boundaries even if they have no
  // text. Limit replacement to the continuous text at the caret.
  const objects = () => Array.from(element.querySelectorAll(EMBEDDED));
  let left = false;
  let right = false;
  for (const node of objects()) {
    if (!range.intersectsNode(node)) continue;
    // A semantic label that still accepts edits is not a safe boundary:
    // Chromium may merge the inserted text into its neighbouring span.
    if (node.contains(caret.startContainer) || !node.matches(EDITING_EDGE)) return null;
    if (caret.comparePoint(node, 0) > 0) {
      range.setEndBefore(node);
      right = true;
      break;
    }
    range.setStartAfter(node);
    left = true;
  }
  if (left || right) {
    const nodes = textNodesIn(range);
    if (!nodes.length) return null;
    if (left) range.setStart(nodes[0]!, 0);
    const last = nodes[nodes.length - 1]!;
    if (right) range.setEnd(last, last.length);
  }
  const atCaret = () => element.contains(range.commonAncestorContainer) && selection.isCollapsed &&
    !!selection.focusNode && range.isPointInRange(selection.focusNode, selection.focusOffset);
  const draft = element.matches('.DraftEditor-root .public-DraftEditor-content') &&
    element.querySelector('[data-contents="true"] [data-block="true"] [data-offset-key]') !== null;
  const slate = slateEditor(element);
  // Slate throttles selection changes for 100 ms. Measuring a paragraph just
  // after typing can queue a trailing update that starts another interval.
  // Wait with the caret collapsed, so beforeinput doesn't flush that update
  // into the previous keystroke's undo batch. Network time counts too.
  const selectAfter = slate ? performance.now() + 220 : 0;
  const selected = () => holdsRange(selection, range);
  let previous: Range | undefined;
  const restore = () => {
    if (!previous || !selected() || deepActiveElement() !== element || !element.contains(previous.startContainer)) return;
    selection.removeAllRanges();
    selection.addRange(previous);
  };
  return {
    element,
    prepare: draft || slate ? async valid => {
      const remaining = selectAfter - performance.now();
      if (remaining > 0) await new Promise(resolve => window.setTimeout(resolve, remaining));
      if (!atCaret() || !valid() || document.hidden) return false;
      previous = selection.getRangeAt(0).cloneRange();
      if (await selectForEdit(selection, range) && selected() && !document.hidden && valid()) return true;
      restore();
      return false;
    } : undefined,
    nodes: () => element.contains(range.commonAncestorContainer) &&
      !objects().some(node => range.intersectsNode(node)) ? textNodesIn(range) : [],
    read: () => range.toString(),
    write: (translation, valid) => {
      if (slate) {
        if (selected() && slateEditor(element)) replaceSelection(element, selection, range, translation, valid);
        window.setTimeout(restore, 0);
        return;
      }
      if (draft) {
        if (!selected()) return;
        // React's Draft editor handles textInput as one undoable edit. A
        // page accepting, rejecting or redirecting it must never get a second write.
        const input = new InputEvent('textInput', { data: translation, bubbles: true, cancelable: true });
        if (element.dispatchEvent(input) && valid() && selected()) document.execCommand('insertText', false, translation);
        // A rejected replacement must not leave a whole paragraph selected.
        // Wait until the controlled editor has applied any accepted change.
        window.setTimeout(restore, 0);
        return;
      }
      if (!atCaret()) return;
      // Lexical holds a selection of its own. A bare insertText can be
      // rolled back before it sees the DOM selection change. Let it apply
      // the exact replacement range without first moving the user's caret.
      if (element.matches('[data-lexical-editor="true"]') && typeof StaticRange !== 'undefined') {
        const { focusNode, focusOffset } = selection;
        const { startContainer, startOffset, endContainer, endOffset } = range;
        const before = new InputEvent('beforeinput', {
          inputType: 'insertText', data: translation, cancelable: true, bubbles: true,
          targetRanges: [new StaticRange({ startContainer, startOffset, endContainer, endOffset })],
        });
        if (!element.dispatchEvent(before) || !valid() || !selection.isCollapsed ||
            selection.focusNode !== focusNode || selection.focusOffset !== focusOffset) return;
      }
      previous = selection.getRangeAt(0).cloneRange();
      selection.removeAllRanges();
      selection.addRange(range);
      replaceSelection(element, selection, range, translation, valid);
      if (selected() && valid()) restore();
    },
  };
}

/** The text field or editable area the caret is in, if what is in it may be rewritten. */
function focusedEditable(): HTMLElement | null {
  const active = deepActiveElement();
  if (active?.matches(READ_ONLY)) return null;
  if (active instanceof HTMLTextAreaElement || (active instanceof HTMLInputElement && plainField(active))) {
    return active.readOnly || active.disabled ? null : active;
  }
  return active instanceof HTMLElement && active.isContentEditable ? active : null;
}

/** What in it would be translated: none in an editable area while text is selected. */
function targetIn(element: HTMLElement): Target | null {
  if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) return fieldTarget(element);
  return editableTarget(element);
}

/**
 * A key not taken is the page's, untouched. The exception is Option on a Mac, which would type a
 * character or start an accent; with Alt on a PC, or with Ctrl, nothing is typed anyway.
 */
function leaveToPage(event: KeyboardEvent) {
  if (IS_MAC && event.altKey && !event.ctrlKey && !event.metaKey) event.preventDefault();
}

/** The chosen shortcut replaces what was typed with its translation; Ctrl+Z brings it back. */
export class InputTranslator {
  private overlay = createOverlay(CSS);
  private toast: HTMLElement | null = null;
  private toastTimer: number | undefined;
  private pending?: { field: HTMLElement; job: string };
  private listening = false;

  constructor(private settings: EffectiveSettings, private readonly policy: Pick<PageTranslator, 'allowedSelection'>) {
    this.listen(!!settings.inputLang);
  }

  updateSettings(next: EffectiveSettings) {
    if (next.inputLang !== this.settings.inputLang) this.cancel();
    this.settings = next;
    this.listen(!!next.inputLang);
  }

  destroy() {
    this.listen(false);
    this.cancel();
    this.overlay.remove();
  }

  /** Keys typed on the page are only looked at while input translation is on. */
  private listen(on: boolean) {
    if (on === this.listening) return;
    this.listening = on;
    const method = on ? 'addEventListener' : 'removeEventListener';
    document[method]('keydown', this.onKeyDown as EventListener, { capture: true });
    document[method]('fullscreenchange', this.onFullscreen);
    document[method]('webkitfullscreenchange', this.onFullscreen);
  }

  private onFullscreen = () => {
    if (isFullscreen()) this.cancel();
  };

  private detach() {
    this.pending?.field.removeEventListener('blur', this.cancel);
    this.pending?.field.removeEventListener('input', this.cancel);
    this.pending?.field.removeEventListener('compositionstart', this.cancel);
    this.pending = undefined;
  }

  // A second draft must not wait for a stale request. A late response
  // cannot dismiss the new toast or write to a field that regained focus.
  cancel = () => {
    const job = this.pending?.job;
    this.detach();
    this.hideToast();
    if (!job) return;
    try {
      void browser.runtime.sendMessage({ type: 'cancelRequests', job }).catch(() => undefined);
    } catch {
      // During reload the old runtime can be gone already.
    }
  };

  private onKeyDown = (event: KeyboardEvent) => {
    if (event.isTrusted && event.key === 'Escape' && !event.isComposing) this.cancel();
    if (!event.isTrusted || !this.settings.inputLang || event.isComposing || pressedShortcut(event) !== this.settings.inputShortcut) return;
    // The page took the key for itself first.
    if (event.defaultPrevented) return;
    // Chosen on another layout or brought in with a backup, it may be what edits text on this one.
    if (shortcutProblem(this.settings.inputShortcut, event.key, IS_MAC)) return;
    const element = focusedEditable();
    // Outside a text field the key is the page's, as if this were not here.
    if (!element) return;
    const scope = inputScope(element);
    if (!this.policy.allowedSelection([element], true, scope)) return;
    const target = isFullscreen() ? null : targetIn(element);
    const text = target && this.policy.allowedSelection(target.nodes(), true, scope) ? target.read() : '';
    if (!target || !/\p{L}/u.test(text)) return leaveToPage(event);
    // Taken: the page does not act on it as well.
    event.preventDefault();
    event.stopPropagation();
    if (event.repeat || this.pending?.field === element) return;
    this.cancel();
    void this.translate(target, text, scope);
  };

  private async translate(target: Target, text: string, scope: InputScope) {
    const address = location.href;
    const targetLang = this.settings.inputLang;
    const job = `input#${++nextInputJob}`;
    const valid = () => this.listening &&
      this.settings.inputLang === targetLang && location.href === address &&
      !document.hidden && !isFullscreen() && focusedEditable() === target.element && this.policy.allowedSelection(target.nodes(), true, scope) &&
      target.read() === text;
    this.pending = { field: target.element, job };
    target.element.addEventListener('blur', this.cancel);
    target.element.addEventListener('input', this.cancel);
    target.element.addEventListener('compositionstart', this.cancel);
    this.showToast(target.element, t('翻译中…'), false);
    const source = text.trim();
    const { parts, lines } = splitLines(source);
    let response: TranslateResponse;
    try {
      response = await sendChecked({ type: 'translate', texts: lines, scene: 'input', targetLang, job },
        () => this.pending?.job === job && valid());
    } catch (error) {
      response = { ok: false, error: (error as Error).message };
    }
    if (this.pending?.job !== job) return;
    const translation = response?.ok ? joinLines(parts, lines, response.translations) : '';
    // Never move the selection until the history boundary has actually passed.
    let delay = typingDelay(target.element);
    while (delay && response?.ok && translation.trim() !== source && valid()) {
      await new Promise(resolve => window.setTimeout(resolve, delay));
      if (this.pending?.job !== job) return;
      if (document.hidden) return this.cancel();
      delay = typingDelay(target.element);
    }
    if (target.prepare && response?.ok && translation.trim() !== source && valid()) {
      const ready = await target.prepare(() => this.pending?.job === job && valid());
      if (this.pending?.job !== job) return;
      if (!ready) return this.cancel();
    }
    this.detach();
    if (!valid() || (response && !response.ok && response.frameBlocked)) return this.hideToast();
    if (!response?.ok) {
      this.showToast(target.element, t('翻译失败：{error}', { error: response?.error ?? t('未知错误') }), true);
      return;
    }
    this.hideToast();
    // Already in that language: rewriting the very same words would only move the caret and add an undo step.
    if (translation.trim() === source) return;
    target.write(text.replace(source, () => translation), valid);
  }

  private showToast(anchor: HTMLElement, text: string, isError: boolean) {
    this.hideToast();
    // Not even a note is put on the page while something is fullscreen.
    if (isFullscreen()) return;
    const surface = document.createElement('div');
    surface.className = 'surface';
    const toast = document.createElement('div');
    toast.className = `toast${isError ? ' error' : ''}`;
    if (!isError) {
      const spinner = document.createElement('span');
      spinner.className = 'spinner';
      toast.append(spinner);
    }
    toast.append(text);
    surface.appendChild(toast);
    this.toast = surface;
    this.overlay.attach();
    this.overlay.root.appendChild(surface);
    const rect = anchor.getBoundingClientRect();
    const box = toast.getBoundingClientRect();
    toast.style.left = `${Math.max(8, Math.min(rect.left, window.innerWidth - box.width - 8))}px`;
    toast.style.top = `${rect.top > box.height + 12 ? rect.top - box.height - 6 : rect.bottom + 6}px`;
    if (isError) this.toastTimer = window.setTimeout(() => this.hideToast(), ERROR_TOAST_MS);
  }

  private hideToast() {
    clearTimeout(this.toastTimer);
    this.toast?.remove();
    this.toast = null;
  }
}
