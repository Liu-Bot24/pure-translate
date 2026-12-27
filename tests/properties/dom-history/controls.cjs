const assert = require('node:assert/strict');
const { requireFixture } = require('./fixture.cjs');

async function identicalInput(env, n) {
  const { load, mount, focus, document, browser } = env;
  const text = (n % 2 ? '输入 ' : 'sentence ') + n;
  const field = mount().appendChild(document.createElement('textarea'));
  field.value = text;
  focus(field);
  const control = Object.create(load('src/content/input-translate').InputTranslator.prototype);
  control.settings = { inputLang: 'en' };
  control.policy = { allowedSelection: () => true };
  control.listening = true;
  control.showToast = control.hideToast = () => {};

  const writes = [];
  const target = { element: field, nodes: () => [field], read: () => field.value, write: value => writes.push(value) };
  for (const answer of [text, 'translated ' + n]) {
    browser.runtime.sendMessage = async () => ({ ok: true, translations: [answer] });
    await control.translate(target, text);
  }
  assert.deepEqual(writes, ['translated ' + n], 'identical text must not create an edit, and changed text must still replace it');
}

async function selectionDirection({ load, document, browser }, n) {
  const target = n % 2 ? 'ar' : 'en';
  const control = Object.create(load('src/content/selection').SelectionTranslator.prototype);
  control.request = 0;
  control.callOff = () => {};
  browser.runtime.sendMessage = async () => ({ ok: true, translations: ['word ' + n] });
  const output = document.createElement('div');
  await control.translate({ text: 'original ' + n, valid: () => true }, target, 'fixture', output);
  assert.equal(output.lang, target);
  assert.equal(output.dir, target === 'ar' ? 'rtl' : 'auto');
}

function fullscreenCard({ load, document, mount, overlay }, n) {
  const control = new (load('src/content/selection').SelectionTranslator)({ selectionMode: 'off' }, { isInside: () => false });
  const root = mount();
  const parts = n % 3 + 1;
  if (parts & 1) control.bar = root.appendChild(document.createElement('aside'));
  if (parts & 2) control.card = root.appendChild(document.createElement('section'));
  control.callOff = control.syncListeners = () => {};
  const before = root.innerHTML;
  overlay.isFullscreen = () => true;
  try {
    const actions = [() => control.onMouseDown({ isTrusted: true }), () => control.onKeyDown({ key: 'Escape' }), () => control.closeAll(), () => control.onScroll()];
    actions[n % actions.length]();
    assert.equal(root.innerHTML, before, 'dismissal cannot remove a card or bar during fullscreen');
  } finally {
    overlay.isFullscreen = () => false;
  }
}

function hoverWhileTyping({ load, document, window, focus }, n, focusMoved) {
  const key = ['Alt', 'Control', 'Shift'][n % 3];
  const tag = ['input', 'textarea', 'select', 'div'][n % 4];
  const field = document.createElement(tag);
  if (tag === 'div') Object.defineProperty(field, 'isContentEditable', { value: true });
  focus(focusMoved ? document.body : field);
  let fire;
  window.setTimeout = fn => { fire = fn; return 1; };
  document.getSelection = () => ({ isCollapsed: true });
  let calls = 0;
  const control = new (load('src/content/paragraph-hotkey').ParagraphHotkey)(
    { paragraphKey: key }, { translateParagraphAt: () => calls++ },
  );
  try {
    control.onKeyDown({ isTrusted: true, key, repeat: false });
    if (focusMoved) {
      requireFixture(fire, 'hover timer must be pending before focus moves');
      focus(field);
    }
    fire?.();
    control.onMouseMove({ isTrusted: true, clientX: n * 2, clientY: n * 3 });
    assert.equal(calls, 0, 'hover may not start or continue while typing');
  } finally {
    control.destroy();
  }
}

function fullscreenWording({ load, document, overlay }, n) {
  const control = Object.create(load('src/content/floating-button').FloatingButton.prototype);
  for (const name of ['ball', 'dot', 'retryButton', 'retryAlt', 'settingsButton', 'hideButton']) control[name] = document.createElement('button');
  control.modes = new Map(['bilingual', 'translationOnly'].map(mode => [mode, document.createElement('button')]));
  control.settings = { displayMode: n % 2 ? 'bilingual' : 'translationOnly' };
  const buttons = [control.retryButton, control.retryAlt, ...control.modes.values()];
  const original = 'before ' + n;
  for (const button of buttons) button.textContent = original;
  overlay.isFullscreen = () => true;
  try {
    control.setState({ active: n % 2 === 0, total: n + 4, done: n, failed: n % 3 });
    for (const button of buttons) assert.equal(button.textContent, original);
    assert.equal(control.retryAlt.getAttribute('aria-label'), null, 'the alternate retry label must also wait');
  } finally {
    overlay.isFullscreen = () => false;
  }
}

function paragraphAtCaret({ load, mount, focus, document }, n) {
  const editor = mount('<div><p></p><p>separate signature</p></div>').firstChild;
  Object.defineProperty(editor, 'isContentEditable', { value: true });
  focus(editor);
  const text = 'long sentence ' + n;
  const node = editor.firstChild.appendChild(document.createTextNode(text));
  const offset = n % (text.length - 1) + 1;
  // Model only collapsed selection and forward/backward paragraph boundaries, in UTF-16 offsets.
  class FieldRange {
    constructor(start, end) {
      this.startOffset = start;
      this.endOffset = end;
      this.commonAncestorContainer = this.startContainer = this.endContainer = node;
    }
    cloneRange() { return new FieldRange(this.startOffset, this.endOffset); }
    setEnd(_node, end) { this.endOffset = end; }
    toString() { return text.slice(this.startOffset, this.endOffset); }
  }
  let range = new FieldRange(offset, offset);
  const selection = {
    isCollapsed: true, rangeCount: 1, getRangeAt: () => range,
    removeAllRanges() {}, addRange: saved => { range = saved; },
    modify(_action, direction) { range = direction === 'backward' ? new FieldRange(0, offset) : new FieldRange(offset, text.length); },
  };
  document.getSelection = () => selection;
  const control = new (load('src/content/input-translate').InputTranslator)(
    { inputLang: 'en', inputShortcut: 'Alt+Backquote' },
    { allowedSelection: nodes => nodes.length === 1 && (nodes[0] === editor || nodes[0] === node) },
  );
  let sent;
  control.translate = (_target, source) => { sent = source; };
  try {
    control.onKeyDown({ isTrusted: true, key: String.fromCharCode(96), code: 'Backquote', altKey: true, getModifierState: () => false, preventDefault() {}, stopPropagation() {} });
    assert.equal(sent, text);
    assert.equal(range.startOffset, offset);
    assert.equal(range.endOffset, offset);
  } finally {
    control.destroy();
  }
}

module.exports = [
  ['58da562', 'Identical input results do not rewrite the field', identicalInput],
  ['938ec84', 'Selection results follow the writing direction of the chosen language', selectionDirection],
  ['0e5ff87', 'A card and its bar stay in the DOM while fullscreen holds', fullscreenCard],
  ['96f2546', 'Holding the hover key while typing sends nothing', (env, n) => hoverWhileTyping(env, n, false)],
  ['67939cc', 'Hover rechecks the editing focus when its timer fires', (env, n) => hoverWhileTyping(env, n, true)],
  ['a46b2c6', 'Floating button labels stay unchanged during fullscreen', fullscreenWording],
  ['65053c9', 'The input shortcut reads both halves of the paragraph at the caret', paragraphAtCaret],
];

