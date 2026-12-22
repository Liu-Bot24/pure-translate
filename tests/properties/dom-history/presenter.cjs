const assert = require('node:assert/strict');
const { requireFixture } = require('./fixture.cjs');

function passage(host, node, parts = new Map()) {
  const sources = node.nodeType === 3 ? [{ node, parent: host, value: node.data, link: null, href: null }] : [];
  return { host, nodes: [node], sources, text: 'same', payload: parts.size ? '<g1>same</g1>' : 'same', parts, envelope: null, fillsHost: false, sameLine: false };
}

function presenter(load, translationOnly = false) {
  return load('src/content/presenter').createPresenter(() => ({ language: { code: 'en' }, style: 'plain', translationOnly, fontScale: 100 }));
}

function slottedPlayer({ load, mount, document }, n) {
  const host = mount('<div><span>source</span></div>').firstChild;
  const shadow = host.attachShadow({ mode: 'open' });
  shadow.innerHTML = '<div class="plyr"><slot></slot></div>';
  const anchor = host.firstChild;
  // LinkeDOM supplies the trees, the browser's distribution algorithm supplies this edge.
  Object.defineProperty(anchor, 'assignedSlot', { get: () => shadow.querySelector('slot') });
  let inner = anchor;
  for (let depth = 0; depth < n % 6; depth++) inner = inner.appendChild(document.createElement('b'));
  const guard = load('src/content/player-boundary').createPlayerBoundary();
  assert.equal(guard.isInside(inner), true);
  assert.equal(guard.batch()(inner), true);
  assert.equal(guard.isInside(host), false);
}

function videoCaption({ load, mount }, n) {
  const tag = n % 2 ? 'p' : 'figcaption';
  const wrapper = mount('<figure><video></video><' + tag + '>Every cabin faces the quiet shore of the northern lake.</' + tag + '></figure>').firstChild;
  const video = wrapper.firstChild;
  const caption = wrapper.lastChild;
  const height = 130 + n * 5;
  const width = 400 + n * 13;
  video.getBoundingClientRect = () => ({ width, height, top: 0, bottom: height });
  caption.getBoundingClientRect = () => ({ width, height: 19, top: height + n, bottom: height + 19 + n });
  wrapper.getBoundingClientRect = () => ({ width, height: height + 19 + n, top: 0, bottom: height + 19 + n });
  wrapper.parentElement.getBoundingClientRect = () => ({ width: 900, height: 1200, top: 0, bottom: 1200 });
  const guard = load('src/content/player-boundary').createPlayerBoundary();
  guard.inspect(wrapper);
  assert.equal(guard.isInside(video), true);
  assert.equal(guard.isInside(caption), false);
}

function outputSlot({ load, mount }, n) {
  const host = mount('<div><span>text</span></div>').firstChild;
  const node = host.firstChild;
  const name = 'slot-' + n;
  node.setAttribute('slot', name);
  const renderer = presenter(load);
  const output = renderer.open(passage(host, node), () => {});
  renderer.update([[output, { kind: 'translation', value: 'words ' + n }]]);
  assert.equal(output.element?.getAttribute('slot'), name);
}

function excludedAtoms({ load, mount, document }, n) {
  const host = mount('<div><span><em>keep</em></span></div>').firstChild;
  const atom = host.firstChild;
  const tag = ['template', 'meter', 'progress'][n % 3];
  let parent = atom;
  for (let depth = 0; depth < Math.floor(n / 3); depth++) parent = parent.appendChild(document.createElement('span'));
  parent.appendChild(document.createElement(tag)).textContent = 'excluded';
  const source = passage(host, atom, new Map([[1, { element: atom, atom: true, media: false }]]));
  source.payload = '<x1/>';
  const renderer = presenter(load);
  const output = renderer.open(source, () => {});
  renderer.update([[output, { kind: 'translation', value: 'translated ' + n + ' <x1/>' }]]);
  assert.equal(output.element?.querySelector('em')?.textContent, 'keep');
  assert.equal(!!output.element.querySelector(tag), false, 'unexpected copied or translated element');
}

function restoredStyles({ load, mount }, n) {
  const host = mount('<p>one paragraph</p>').firstChild;
  const before = new Map([['--pt-padding', (n + 3) + 'px'], ['--pt-margin', (n + 1) + 'em']]);
  const declarations = new Map(before);
  host.setAttribute('style', '--pt-padding:1px');
  // Only CSS declaration reads/writes are modelled. Browser layout and CSS priority are outside this test.
  Object.defineProperty(host, 'style', { value: {
    setProperty: (key, value) => declarations.set(key, value), removeProperty: key => declarations.delete(key),
    getPropertyValue: key => declarations.get(key) || '', getPropertyPriority: () => '',
  } });
  host.computedStyleMap = () => new Map([['padding', '2px'], ['margin', 'auto']]);
  const source = { ...passage(host, host.firstChild), fillsHost: true };
  const renderer = presenter(load, true);
  const output = renderer.open(source, () => {});
  renderer.update([[output, { kind: 'translation', value: 'words ' + n }]]);
  renderer.update([[output, null]]);
  assert.deepEqual(declarations, before);
}

function clearedSource({ load, document, mount, scope }, n) {
  const host = mount('<div></div>').firstChild;
  const text = host.appendChild(document.createTextNode('my words ' + n));
  host.appendChild(document.createElement('b'));
  const renderer = presenter(load, true);
  const output = renderer.open(passage(host, text), () => {});
  const records = [];
  let notify;
  scope.MutationObserver = class {
    constructor(callback) { notify = callback; }
    observe() {}
    takeRecords() { return records.splice(0); }
    disconnect() {}
  };
  // Both public observer contracts existed in this history. Deliver the extension edit before the page edit in each.
  const tracker = load('src/content/change-tracker').createChangeTracker({
    edited: node => renderer.pageEdited(node), isOwnEdit: (...args) => renderer.isOwnEdit(...args), changed() {}, inUse: () => false,
  });
  tracker.start(host);
  const hide = () => {
    const oldValue = text.data;
    renderer.update([[output, { kind: 'translation', value: 'translation ' + n }]]);
    records.push({ type: 'characterData', target: text, oldValue });
  };
  if (tracker.writing) tracker.writing(hide);
  else { hide(); notify(records.splice(0)); }
  // The historical renderer cleared the Text. The current one writes a nonempty
  // translation. In both cases the site now explicitly writes the empty string.
  requireFixture(text.data === '' || text.data === 'translation ' + n, 'the renderer did not change the source');
  text.data = '';
  notify([{ type: 'characterData', target: text, oldValue: '' }]);
  renderer.update([[output, null]]);
  tracker.stop();
  assert.equal(text.data, '', 'the later edit by the page must survive restore');
}

const cases = [
  ['981f1ab', 'Slotted descendants are inside their rendered player', slottedPlayer],
  ['bfbca45', 'A paragraph or caption below the video remains readable', videoCaption],
  ['6dc9082', 'A translation shares the named slot of its source', outputSlot],
  ['5bf9c40', 'Copied atoms omit templates, meters and progress bars while keeping ordinary markup', excludedAtoms],
  ['f45bfd9', 'Translation-only restore returns custom spacing declarations', restoredStyles],
  ['b2b41b2', 'Source cleared by the page stays empty after restore', clearedSource],
];
module.exports = { passage, cases };

