import { sendChecked } from './dispatch';
import type { PageTranslator } from './page-translator';
import { inputScope, plainField, type InputScope } from './source-policy';
import { selectionFor, textNodesIn } from './selection-range';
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
const IS_MAC = /Mac/i.test(navigator.userAgent);
const READ_ONLY = '[aria-readonly="true" i],[aria-disabled="true" i]';
const EDITING_EDGE = 'a[href],img,[contenteditable="false" i]';
const EMBEDDED = EDITING_EDGE + ',' + READ_ONLY + ',[role="link" i],[role="button" i],button,input,textarea,select,' +
  'svg,video,audio,canvas,iframe,object,embed,[data-lexical-decorator]';

interface Target {
  element: HTMLElement;
  nodes(): Node[];
  read(): string;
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
  return {
    element,
    nodes: () => element.contains(range.commonAncestorContainer) &&
      !objects().some(node => range.intersectsNode(node)) ? textNodesIn(range) : [],
    read: () => range.toString(),
    write: (translation, valid) => {
      if (!element.contains(range.commonAncestorContainer) || !selection.isCollapsed ||
          !selection.focusNode || !range.isPointInRange(selection.focusNode, selection.focusOffset)) return;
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
      selection.removeAllRanges();
      selection.addRange(range);
      document.execCommand('insertText', false, translation);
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
  private busy = false;
  private listening = false;

  constructor(private settings: EffectiveSettings, private readonly policy: Pick<PageTranslator, 'allowedSelection'>) {
    this.listen(!!settings.inputLang);
  }

  updateSettings(next: EffectiveSettings) {
    this.settings = next;
    this.listen(!!next.inputLang);
  }

  destroy() {
    this.listen(false);
    this.hideToast();
    this.overlay.remove();
  }

  /** Keys typed on the page are only looked at while input translation is on. */
  private listen(on: boolean) {
    if (on === this.listening) return;
    this.listening = on;
    if (on) document.addEventListener('keydown', this.onKeyDown, { capture: true });
    else document.removeEventListener('keydown', this.onKeyDown, { capture: true });
  }

  private onKeyDown = (event: KeyboardEvent) => {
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
    if (event.repeat || this.busy) return;
    void this.translate(target, text, scope);
  };

  private async translate(target: Target, text: string, scope: InputScope) {
    const address = location.href;
    const targetLang = this.settings.inputLang;
    const valid = () => this.listening && this.settings.inputLang === targetLang && location.href === address &&
      !isFullscreen() && focusedEditable() === target.element && this.policy.allowedSelection(target.nodes(), true, scope) &&
      target.read() === text;
    this.busy = true;
    this.showToast(target.element, t('翻译中…'), false);
    const source = text.trim();
    const { parts, lines } = splitLines(source);
    let response: TranslateResponse;
    try {
      response = await sendChecked({ type: 'translate', texts: lines, scene: 'input', targetLang }, valid);
    } catch (error) {
      response = { ok: false, error: (error as Error).message };
    }
    this.busy = false;
    if (!valid() || (response && !response.ok && response.frameBlocked)) return this.hideToast();
    if (!response?.ok) {
      this.showToast(target.element, t('翻译失败：{error}', { error: response?.error ?? t('未知错误') }), true);
      return;
    }
    this.hideToast();
    const translation = joinLines(parts, lines, response.translations);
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
