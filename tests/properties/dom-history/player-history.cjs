const assert = require('node:assert/strict');
const { requireFixture } = require('./fixture.cjs');

function page(env) {
  const Controller = env.load('src/content/page-translator').PageTranslator;
  const tr = new Controller({ include: '', exclude: '', targetLang: 'en', displayStyle: 'plain', fontScale: 100,
    displayMode: 'bilingual', smartContext: { enabled: false }, skipLangs: [], translateTitle: true }, true, () => {});
  tr.scheduleNotify = tr.scheduleFlush = () => {};
  return tr;
}

function playerGuard(env) {
  const module = 'src/content/player-boundary';
  return env.hasModule(module)
    ? env.load(module).createPlayerBoundary()
    : new (env.load('src/content/player-guard').PlayerGuard)();
}

function textWalker(document) {
  // LinkeDOM's walker does not implement FILTER_SKIP and FILTER_REJECT.
  document.createTreeWalker = (root, _mask, accept) => {
    const matches = [];
    function visit(node) {
      const verdict = accept(node);
      if (verdict === 1) matches.push(node);
      if (verdict !== 2) for (const child of node.childNodes) visit(child);
    }
    for (const child of root.childNodes) visit(child);
    return { currentNode: root, nextNode() { return this.currentNode = matches.shift() ?? null; } };
  };
}

function inspect(guard, root) { return (guard.inspect ?? guard.refresh).call(guard, root); }
function inside(guard, node) { return (guard.isInside ?? guard.isInsidePlayer).call(guard, node); }
const box = (width, height) => ({ width, height, top: 0, bottom: height, left: 0, right: width });

function hiddenVideo(env, n, shell) {
  textWalker(env.document);
  if (shell) {
    const wrap = env.mount('<section><div><video></video><p>frame prose</p></div><span>controls</span></section>').firstChild;
    const video = wrap.querySelector('video');
    video.getBoundingClientRect = () => box(n, n);
    const guard = playerGuard(env);
    inspect(guard, wrap);
    assert.equal(inside(guard, wrap.lastElementChild), true, 'the outer shell should guard its controls independently of inner prose');
  } else {
    env.document.body.innerHTML = '<div><video></video></div><p>page article text</p>';
    const video = env.document.querySelector('video');
    video.getBoundingClientRect = () => box(n, n);
    const guard = playerGuard(env);
    inspect(guard, env.document);
    assert.equal(inside(guard, env.document.querySelector('p')), false, 'an unlaid video should not make body a player');
    assert.equal(inside(guard, video), true);
  }
}

function movedVideo(env, n) {
  const root = env.mount('<section><video></video></section><section><span>later controls</span></section>');
  const from = root.firstChild, to = root.lastChild, video = from.firstChild;
  for (const el of [from, to, video]) el.getBoundingClientRect = () => box(300 + n, 160 + n);
  root.getBoundingClientRect = () => box(900, 900);
  const guard = playerGuard(env);
  inspect(guard, root);
  requireFixture(inside(guard, video), 'first player was not registered');
  to.appendChild(video);
  inspect(guard, root);
  assert.equal(inside(guard, to.firstChild), true, 'a video moved after layout must protect the new controls');
}

function guardedShadow(env, n, discover) {
  const tr = page(env);
  const host = env.mount('<div></div>').firstChild;
  let node = host;
  let shadow;
  for (let depth = 0; depth <= n % 3; depth++) {
    shadow = node.attachShadow({ mode: 'open' });
    node = shadow.appendChild(env.document.createElement('section'));
  }
  node.innerHTML = '<video></video><span>controls</span>';
  if (discover) {
    const video = node.firstChild;
    video.getBoundingClientRect = node.getBoundingClientRect = () => box(320, 190);
    host.getBoundingClientRect = () => box(900, 900);
    tr.running = true;
    tr.mutations = { observe() {} };
    tr.customCss = () => '';
    tr.watchShadowRoot(shadow);
    assert.equal(inside(tr.guard, node.lastChild), true, 'a newly observed shadow root must inspect its player before scanning');
  } else {
    host.className = 'plyr';
    assert.equal(inside(tr.guard, node.lastChild), true, 'player ancestry crosses each ShadowRoot');
  }
}

module.exports = { cases: [
  ['5eb3e66', 'An unlaid video never guards the whole document', (env, n) => hiddenVideo(env, n, false)],
  ['e273240', 'An unlaid video guards an eligible outer shell when its inner frame contains prose', (env, n) => hiddenVideo(env, n, true)],
  ['907e2ca', 'Videos moved between containers guard the new controls after refresh', movedVideo],
  ['57b00fa', 'A rendered descendant inside a player stays protected through shadow hosts', (env, n) => guardedShadow(env, n, false)],
  ['946eef4', 'A player wholly inside a newly observed shadow tree is detected', (env, n) => guardedShadow(env, n, true)],
] };
