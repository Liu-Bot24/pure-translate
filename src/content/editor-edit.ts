import { deepActiveElement, isFullscreen } from './overlay';

export const READ_ONLY = '[aria-readonly="true" i],[aria-disabled="true" i]';
export const EDITING_EDGE = 'a[href],img,[contenteditable="false" i]';
export const EMBEDDED = EDITING_EDGE + ',' + READ_ONLY + ',[role="link" i],[role="button" i],button,input,textarea,select,' +
  'svg,video,audio,canvas,iframe,object,embed,[data-lexical-decorator]';

// A live Range can acquire an attachment without changing its text. Check
// both the saved endpoints and the objects actually covered at write time.
export function selectionWriteGuard(field: HTMLElement, range: Range) {
  const { startContainer, startOffset, endContainer, endOffset } = range;
  return () => {
    if (!field.isContentEditable || field.matches(READ_ONLY) || range.collapsed ||
        range.startContainer !== startContainer || range.startOffset !== startOffset ||
        range.endContainer !== endContainer || range.endOffset !== endOffset) return false;
    const root = range.commonAncestorContainer;
    if (!field.contains(root)) return false;
    const objects = EMBEDDED + ',[role="img" i],hr,math';
    if (root instanceof Element) {
      for (const node of root.querySelectorAll(objects)) {
        if (range.intersectsNode(node)) return false;
      }
    }
    for (let el = root instanceof Element ? root : root.parentElement; el && el !== field; el = el.parentElement) {
      if (!el.matches(objects)) continue;
      if (!el.matches('a[href]') || el.matches(READ_ONLY)) return false;
      // Chromium can remove a whole link or put its replacement outside it
      // when one edge is selected. An interior edit keeps both sides.
      const edge = new Range();
      edge.selectNodeContents(el);
      edge.setEnd(startContainer, startOffset);
      if (!edge.toString().trim()) return false;
      edge.selectNodeContents(el);
      edge.setStart(endContainer, endOffset);
      if (!edge.toString().trim()) return false;
    }
    return true;
  };
}

/** A controlled editor tracks its own selection. Replacing DOM text before it has
 * synchronized can leave the submitted draft different from the visible
 * one after undo. Use only a real selection notification for this editor. */
export function selectForEdit(selection: Selection, range: Range): Promise<boolean> {
  return new Promise(resolve => {
    const finish = (ready: boolean) => {
      clearTimeout(timer);
      document.removeEventListener('selectionchange', changed);
      resolve(ready);
    };
    const changed = (event: Event) => {
      if (!event.isTrusted) return;
      document.removeEventListener('selectionchange', changed);
      // Let all of the page's selection listeners finish before inserting.
      // Slate debounces selectionchange to the next task. Applying the
      // replacement in that task can merge it with the previous keystroke.
      const parent = range.startContainer instanceof Element ? range.startContainer : range.startContainer.parentElement;
      window.setTimeout(() => finish(true), parent?.closest('[data-slate-editor]') ? 12 : 0);
    };
    const timer = window.setTimeout(() => finish(false), 300);
    document.addEventListener('selectionchange', changed);
    selection.removeAllRanges();
    selection.addRange(range);
  });
}

/** Chromium can hand back a fresh Range for the same selection in a
 * shadow tree. Neither matching text nor matching offsets alone suffice. */
export function holdsRange(selection: Selection, range: Range) {
  if (selection.rangeCount !== 1 || range.collapsed) return false;
  const active = selection.getRangeAt(0);
  return active === range || (range.startContainer.getRootNode() instanceof ShadowRoot &&
    active.startContainer === range.startContainer && active.startOffset === range.startOffset &&
    active.endContainer === range.endContainer && active.endOffset === range.endOffset);
}

export function slateEditor(element: HTMLElement) {
  return element.matches('[data-slate-editor="true"][data-slate-node="value"]');
}

const TINY = '.mce-content-body[contenteditable="true"]:is(#tinymce,.mce-edit-focus)';
const typing = new WeakSet<HTMLElement>();
const lastEdit = new WeakMap<HTMLElement, number>();

/** Remember only the existence of a pending typing group, never the keystrokes or text. */
export function trackTyping(event: Event) {
  if (!event.isTrusted) return;
  const field = event.composedPath()[0];
  if (!(field instanceof HTMLElement) || !field.isContentEditable) return;
  if (field.classList.contains('mce-content-body') && field.matches(TINY)) typing.add(field);
  if (field.classList.contains('ProseMirror') || field.classList.contains('ql-editor')) {
    lastEdit.set(field, performance.now());
  }
}

// These editors group nearby DOM changes by time. Wait only for the
// remainder of the default history interval after an actual input event.
// Do not select text or move the caret while waiting for that interval.
export function typingDelay(field: HTMLElement) {
  const time = lastEdit.get(field);
  if (time === undefined) return 0;
  const interval = field.matches('.ql-container > .ql-editor') ? 1000 : field.matches('.ProseMirror') ? 500 : 0;
  return Math.max(0, Math.ceil(time + interval - performance.now()));
}

/** Slate edits a separate model. Its beforeinput handler consumes this specific
 * range as a single edit. A native fallback could update only the visible DOM.
 * TinyMCE instead tracks replacement events on its DOM-backed editing surface. */
export function replaceSelection(field: HTMLElement, selection: Selection, range: Range,
                                 text: string, valid: () => boolean) {
  const current = () => !document.hidden && !isFullscreen() && deepActiveElement() === field &&
    field.isContentEditable && holdsRange(selection, range) && field.contains(range.commonAncestorContainer) && valid();
  if (!current()) return;
  const slate = slateEditor(field);
  const tiny = field.matches(TINY);
  if (!slate && !tiny) {
    document.execCommand('insertText', false, text);
    return;
  }
  const { startContainer, startOffset, endContainer, endOffset } = range;
  const inputType = 'insertReplacementText';
  const before = new InputEvent('beforeinput', {
    inputType, data: text, bubbles: true, cancelable: true,
    targetRanges: [new StaticRange({ startContainer, startOffset, endContainer, endOffset })],
  });
  if (!field.dispatchEvent(before) || slate || !current()) return;

  // A typing group still open at replacement would make Undo lose the
  // last typed letters as well. Flush only a previously observed edit.
  if (typing.delete(field)) {
    field.dispatchEvent(new InputEvent('input', { inputType: 'insertText', bubbles: true }));
    if (!current()) return;
  }
  if (range.startContainer !== startContainer || range.endContainer !== endContainer ||
      range.startOffset !== startOffset || range.endOffset !== endOffset) return;
  if (startContainer === endContainer && startContainer instanceof Text && !/[\r\n]/.test(text)) {
    startContainer.replaceData(startOffset, endOffset - startOffset, text);
    selection.collapse(startContainer, startOffset + text.length);
  } else {
    // Let Chromium keep rich boundaries and line breaks intact.
    if (!document.execCommand('insertText', false, text)) return;
    typing.delete(field);
  }
  field.dispatchEvent(new InputEvent('input', { inputType, data: text, bubbles: true }));
}
