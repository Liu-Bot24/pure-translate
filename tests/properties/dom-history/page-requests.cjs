const assert = require('node:assert/strict');
const { requireFixture } = require('./fixture.cjs');

function controller({ load }) {
  const control = Object.create(load('src/content/page-translator').PageTranslator.prototype);
  return Object.assign(control, {
    active: true, running: true, isTop: true, automatic: () => false, generation: 1, pageEpoch: 1, inFlight: 0, contextStatus: 'none',
    settings: { targetLang: 'zh-CN', skipLangs: [], translateTitle: true, smartContext: { enabled: false } },
    items: new Map(), cache: new Map(), queue: [], recent: [],
    scheduleNotify() {}, scheduleFlush() {}, flush() {}, render() {}, run() {}, untrack() {},
  });
}

// The page engine used unit/container/source up to 0be56fd. Both shapes represent the same fixture.
function itemFor(host, node, n) {
  const payload = 'source ' + n;
  const passage = { host, container: host, nodes: [node], text: 'text ' + n, source: payload, payload, parts: new Map(), envelope: null, fillsHost: false };
  return { passage, unit: passage, el: null, output: { element: null }, state: 'pending', dead: false };
}

async function titleRequests(env, n) {
  const control = controller(env);
  const sent = [];
  env.scope.setTimeout = fn => { fn(); return 0; }; // The title is already settled in this fixture.
  env.browser.runtime.sendMessage = async message => { sent.push(...message.texts); return { ok: true, translations: ['好'] }; };
  env.document.title = '这是中文的标题' + n;
  await control.translateTitle();
  const foreign = 'English weather report ' + n;
  env.document.title = foreign;
  await control.translateTitle();
  assert.deepEqual(sent, [foreign], 'the title already in the target language costs no request');
}

async function sweep(env, n) {
  const control = controller(env);
  const same = { alreadyTarget: true }, foreign = { alreadyTarget: false };
  const targets = [{ unit: same, passage: same }, { unit: foreign, passage: foreign }];
  if (n % 2) targets.reverse();
  const sent = [];
  control.nodeAt = () => env.document.body;
  control.locateParagraphs = () => targets;
  control.isLeftAlone = async source => source.alreadyTarget;
  control.showParagraphs = chosen => sent.push(...chosen);
  control.translateParagraphAt(n, 3 * n, false);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(sent.map(target => target.passage), [foreign]);
}

async function staleSelection(env, n) {
  const control = controller(env);
  const text = env.document.createTextNode('test ' + n);
  let answer;
  const shown = [];
  control.locateParagraphs = () => [{ unit: {}, passage: {} }];
  control.isLeftAlone = () => new Promise(resolve => { answer = resolve; });
  control.showParagraphs = chosen => shown.push(...chosen);
  const task = control.translateRange({
    commonAncestorContainer: text, startContainer: text, endContainer: text, startOffset: 0, endOffset: text.length, collapsed: false,
  });
  requireFixture(answer, 'the language probe did not start');
  if (n % 2) control.generation++;
  else env.overlay.isFullscreen = () => true;
  try {
    answer(false);
    await task;
    assert.equal(shown.length, 0, 'a newer generation or fullscreen invalidates the pending selection');
  } finally {
    env.overlay.isFullscreen = () => false;
  }
}

async function waitingMark(env, n) {
  const control = controller(env);
  const item = itemFor(env.document.body, env.document.createTextNode('ready ' + n), n);
  item.forced = true;
  const drawn = [];
  control.render = next => drawn.push(next.state);
  await control.enqueue(item);
  assert.equal(control.queue.length, 1);
  assert.ok(drawn.includes('queued'), 'waiting must be rendered before any send slot becomes free');
}

function crossedRequests(env, n) {
  const control = controller(env);
  const host = env.mount('<p>the same paragraph</p>').firstChild;
  const item = itemFor(host, host.firstChild, n);
  control.items.set(host, [item]);
  control.newItem = () => ({ ...item });
  control.enqueue = async () => {};
  // The first request established an item after the second captured its list of targets.
  control.showParagraphs([{ host, container: host, unit: item.unit, passage: item.passage }]);
  assert.equal(control.items.get(host).length, 1);
  assert.equal(control.items.get(host)[0], item);
}

async function precedingText(env, n, reverseDiscovery) {
  const control = controller(env);
  const host = env.mount();
  const items = Array.from({ length: 4 + n % 3 }, (_, index) => {
    const node = host.appendChild(env.document.createElement('span'));
    node.textContent = 'paragraph ' + index;
    const item = itemFor(host, node, index);
    item.passage.sources = [{ node: node.firstChild, parent: node, value: node.textContent }];
    item.passage.payload = item.passage.text;
    return item;
  });
  control.presenter = { readText(node) { return node.data; } };
  control.segmenter = { canScan() { return true; } };
  control.guard = { isInside() { return false; } };
  const neighbours = 2 + n % 2;
  control.settings.smartContext = { enabled: true, neighbours };
  control.items.set(host, reverseDiscovery ? [...items].reverse() : items);
  const last = items.at(-1);
  const expected = items.slice(-(neighbours + 1), -1).map(item => item.passage.text);
  if (reverseDiscovery) {
    assert.deepEqual(Array.from(control.preceding(last, neighbours)), expected);
    return;
  }
  control.recent = ['unrelated earlier request'];
  let message;
  env.browser.runtime.sendMessage = async sent => { message = sent; return { ok: true, translations: ['answer'] }; };
  await control.send([last], [last.passage.payload]);
  requireFixture(message, 'no translation request captured');
  assert.deepEqual(Array.from(message.before ?? []), expected);
}

module.exports = [
  ['128f597', 'Only a foreign title is sent to the translator', titleRequests],
  ['70dd5c5', 'A passive paragraph sweep selects foreign text only', sweep],
  ['6dd1202', 'An asynchronous selection cannot write after fullscreen or a generation change', staleSelection],
  ['84fd39a', 'A queued paragraph is marked before a request is sent', waitingMark],
  ['4578d7a', 'Overlapping paragraph requests reuse the item established first', crossedRequests],
  ['2b42f2b', 'A request carries the preceding text of its page, not the previous request', (env, n) => precedingText(env, n, false)],
  ['a94d329', 'Preceding text follows DOM order regardless of discovery order', (env, n) => precedingText(env, n, true)],
];

