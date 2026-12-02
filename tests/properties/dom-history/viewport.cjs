const assert = require('node:assert/strict');
const { requireFixture } = require('./fixture.cjs');

function viewport(env, n, checkRelease) {
  const { scope, document, mount, load } = env;
  const timers = [], observers = [];
  scope.top = {}; // An inner frame cannot read its parent's viewport.
  scope.setTimeout = fn => { timers.push(fn); return timers.length; };
  scope.clearTimeout = () => {};
  scope.IntersectionObserver = class {
    constructor(callback) { this.notify = callback; this.held = new Set(); observers.push(this); }
    observe(target) { this.held.add(target); }
    unobserve(target) { this.held.delete(target); }
    disconnect() { this.held.clear(); }
  };

  const gate = load('src/content/viewport-gate').createViewportGate({ marginPx: n * 20, reached() {}, shown() {} });
  try {
    for (let i = 0; i < 400; i++) gate.wait({ getRootNode: () => document });
    const shadow = mount().attachShadow({ mode: 'open' });
    let listeners = 0;
    shadow.addEventListener = () => listeners++;
    shadow.removeEventListener = () => listeners--;
    const trigger = { getRootNode: () => shadow };
    gate.wait(trigger); // Target 401 crosses the direct-observation threshold.
    if (checkRelease) {
      for (let i = 0; i < n; i++) gate.wait({ getRootNode: () => document });
      requireFixture(listeners > 0, 'no shadow scroll listener installed');
      shadow.host.remove();
      gate.forget(trigger);
      gate.releaseDetached();
      assert.equal(listeners, 0, 'the removed shadow root must release every listener');
    } else {
      const probe = observers[1];
      timers.shift()();
      requireFixture(probe.held.has(document.documentElement), 'no frame probe scheduled');
      probe.notify([{ isIntersecting: false, boundingClientRect: { left: 0, top: 0, right: 720, bottom: 480 } }]);
      assert.equal(probe.held.has(document.documentElement), false, 'a frame probe is observed for just one look');
    }
  } finally {
    gate.stop();
  }
}

module.exports = [
  ['8d09841', 'Each look into a frame disconnects its one-shot viewport probe', (env, n) => viewport(env, n, false)],
  ['6dc3f04', 'A shadow target crossing the direct-observation threshold releases its listener', (env, n) => viewport(env, n, true)],
];

