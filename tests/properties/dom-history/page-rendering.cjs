const assert = require('node:assert/strict');
const { requireFixture } = require('./fixture.cjs');
const { passage } = require('./presenter.cjs');

function page({ load }) {
  const Controller = load('src/content/page-translator').PageTranslator;
  const control = new Controller({
    include: '', exclude: '', targetLang: 'en', displayStyle: 'plain', fontScale: 100,
    displayMode: 'bilingual', smartContext: { enabled: false }, skipLangs: [],
  }, true, () => {});
  control.running = control.active = true;
  control.scheduleNotify = control.stopIfIdle = () => {};
  control.followNavigation = () => false;
  return control;
}

function installedItem(control, source) {
  const output = control.presenter.open(source, () => {});
  const item = { passage: source, output, state: 'done', dead: false, translation: 'translated', target: null, reinserts: 0 };
  control.items.set(source.host, [item]);
  control.itemByOutput.set(output, item);
  return item;
}

function deliverMutations(control, changes) {
  const tasks = [];
  control.tracker.take = () => ({
    touched: new Set(), arrived: new Set(), displaced: new Set(), editable: new Set(),
    ariaChanged: new Set(), scopeChanged: new Set(), redistributed: new Set(), detached: false, ...changes,
  });
  control.segmenter = { beginPass() {}, canScan: () => true, startsPassages: () => true, hostOf: () => null };
  control.scanning = { add(batch) { tasks.push(...batch); }, run() {}, remove() {} };
  control.processMutations();
  return tasks;
}

function linksRebuilt(env, n) {
  const control = page(env);
  const host = env.mount('<div><a href="/old">same</a></div>').firstChild;
  const old = host.firstChild;
  const next = old.cloneNode(true);
  const destination = '/new/' + n;
  next.setAttribute('href', destination);
  // Some LinkeDOM versions omit isEqualNode. This fixture compares HTML anchors only.
  if (!old.isEqualNode) env.scope.Element.prototype.isEqualNode = function (other) { return this.outerHTML === other.outerHTML; };
  const source = anchor => passage(host, anchor, new Map([[1, { element: anchor, atom: false, media: false }]]));
  const item = installedItem(control, source(old));
  item.state = 'pending';
  host.replaceChild(next, old);
  control.reconcile(host, [source(next)]);
  assert.equal(control.items.get(host)[0], item);
  assert.equal(item.output.passage.parts.get(1).element.getAttribute('href'), destination);
}

function changedBeforeDrawing(env, n, moved) {
  const control = page(env);
  const root = env.mount('<section><b>source</b></section><aside></aside>');
  const host = root.firstChild;
  const node = host.firstChild;
  const source = passage(host, node);
  const item = installedItem(control, source);
  item.state = ['queued', 'loading', 'done', 'error'][n % 4];
  // Establish that this passage actually renders when its original host is still writable.
  const ordinary = control.newItem(source);
  ordinary.state = 'done';
  ordinary.translation = 'translated ' + n;
  control.toDraw.add(ordinary);
  control.draw();
  requireFixture(ordinary.output.element?.isConnected, 'ordinary paragraph could not render');
  control.presenter.update([[ordinary.output, null]]);

  if (moved) root.lastChild.appendChild(node);
  else Object.defineProperty(n % 2 ? host : node, 'isContentEditable', { value: true, configurable: true });
  control.toDraw.add(item);
  control.draw();
  assert.equal(!!root.querySelector(':is(pt-translation,pttranslation)'), false, 'unexpected copied or translated element');
}

function copiedOutput(env, n) {
  const control = page(env);
  const host = env.mount('<section><b>source</b></section>').firstChild;
  const item = installedItem(control, passage(host, host.firstChild));
  item.state = n % 2 ? 'done' : 'loading';
  control.toDraw.add(item);
  control.draw();
  requireFixture(item.output.element, 'no output to clone');
  const root = env.mount();
  root.appendChild(host);
  const clone = host.cloneNode(true);
  let parent = root;
  for (let depth = 0; depth < Math.floor(n / 2); depth++) parent = parent.appendChild(env.document.createElement('div'));
  parent.appendChild(clone);
  deliverMutations(control, { arrived: new Set([clone]) });
  assert.ok(host.querySelector(':is(pt-translation,pttranslation)'), 'original output stays');
  assert.equal(!!clone.querySelector(':is(pt-translation,pttranslation)'), false, 'unexpected copied or translated element');
  assert.equal(clone.querySelector('b').textContent, 'source');
}

function editorAfterDrawing(env, n) {
  const control = page(env);
  const outer = env.mount('<section><div><b>source</b></div></section>').firstChild;
  const host = outer.firstChild;
  const item = installedItem(control, passage(host, host.firstChild));
  item.state = n % 2 ? 'loading' : 'done';
  control.toDraw.add(item);
  control.draw();
  requireFixture(item.output.element?.isConnected, 'ordinary paragraph could not render');
  const editable = n % 2 ? outer : host;
  Object.defineProperty(editable, 'isContentEditable', { value: true });
  deliverMutations(control, { editable: new Set([editable]) });
  assert.equal(control.items.has(host), false);
  assert.equal(!!host.querySelector(':is(pt-translation,pttranslation)'), false, 'unexpected copied or translated element');
}

function shadowSiteRule(env, n) {
  const control = page(env);
  const scope = env.mount('<div><span></span></div>').firstChild;
  scope.className = 'scope-' + n;
  control.rule = { include: '.' + scope.className };
  let node = scope.firstChild;
  for (let depth = 0; depth <= n % 4; depth++) {
    node = node.attachShadow({ mode: 'open' }).appendChild(env.document.createElement('span'));
  }
  const text = node.appendChild(env.document.createTextNode('added ' + n));
  // Chromium reports descendants of connected shadow roots as connected.
  if (!text.isConnected) Object.defineProperty(text, 'isConnected', { value: true });
  const tasks = deliverMutations(control, { touched: new Set([text]) });
  assert.ok(tasks.some(task => task.host === scope && task.deep), 'the site rule must rescan its matching ancestor');
}

function twins(env, n) {
  const { document, load, mount } = env;
  const host = mount();
  const count = 2 + n % 4;
  const translated = n % count;
  const items = Array.from({ length: count }, (_, index) => {
    const span = host.appendChild(document.createElement('span'));
    span.textContent = 'same ' + n;
    const element = index === translated ? document.createElement('aside') : null;
    return { passage: passage(host, span), output: { element, shown: element ? { kind: 'translation' } : null } };
  });
  const control = Object.create(load('src/content/page-translator').PageTranslator.prototype);
  control.segmenter = { beginPass() {}, hostOf: () => host };
  control.items = new Map([[host, items]]);
  for (const [index, item] of items.entries()) {
    const text = item.passage.nodes[0].firstChild;
    const range = { commonAncestorContainer: text, startContainer: text, endContainer: text, startOffset: 0, endOffset: 3, collapsed: false };
    assert.equal(control.rangeIsTranslated(range), index === translated, 'the shown item must have this exact source node');
  }
}

module.exports = [
  ['446ba9d', 'Rebuilt paragraphs with identical words pick up replacement links', linksRebuilt],
  ['fed2d4c', 'A paragraph becoming editable before painting is left alone', (env, n) => changedBeforeDrawing(env, n, false)],
  ['a6d1e2b', 'An output cannot follow a source moved into a different host before painting', (env, n) => changedBeforeDrawing(env, n, true)],
  ['7ebafdb', 'A page clone keeps its ordinary content without a duplicate translation or waiting mark', copiedOutput],
  ['a0dbd94', 'An existing translation is removed when its containing element becomes editable', editorAfterDrawing],
  ['20e33c6', 'A site rule reaches newly changed text below a shadow boundary', shadowSiteRule],
  ['93995ad', 'A shown translation is distinguished from a same-text sibling', twins],
];

