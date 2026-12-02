const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const { createRequire } = require('node:module');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

// WXT declares LinkeDOM directly. Resolve it from WXT whether pnpm hoists it or not.
const { parseHTML } = createRequire(require.resolve('wxt'))('linkedom');
const project = path.resolve(__dirname, '../../..');
const compiled = new Map();

class LoadError extends Error {}

function sourceOf(revision, id) {
  if (!/^src\/(?:[\w-]+\/)*[\w-]+$/.test(id)) throw new LoadError('Unexpected module ' + id);
  const filename = id + '.ts';
  const key = (revision ?? 'worktree') + ':' + filename;
  if (compiled.has(key)) return compiled.get(key);
  try {
    const source = revision
      ? execFileSync('git', ['show', revision + ':' + filename], { cwd: project, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
      : fs.readFileSync(path.join(project, filename), 'utf8');
    const result = ts.transpileModule(source, {
      fileName: filename,
      reportDiagnostics: true,
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
    });
    const error = result.diagnostics?.find(diagnostic => diagnostic.category === ts.DiagnosticCategory.Error);
    if (error) throw new Error(ts.flattenDiagnosticMessageText(error.messageText, '\n'));
    compiled.set(key, result.outputText);
    return result.outputText;
  } catch (cause) {
    throw new LoadError('Could not load ' + key + ': ' + cause.message, { cause });
  }
}

function fixture(revision) {
  const { document, window: dom } = parseHTML('<html><head></head><body></body></html>');
  const browser = {
    i18n: { getUILanguage: () => 'en' },
    runtime: { sendMessage: () => { throw new Error('Unexpected extension message'); } },
  };
  const scope = vm.createContext({
    document, navigator: { userAgent: 'property test', languages: ['en'] }, location: new URL('https://example.invalid/article'),
    URL, performance, setTimeout, clearTimeout, clearInterval, queueMicrotask, console,
    fetch: () => { throw new Error('Network disabled in DOM property tests'); },
    getComputedStyle: () => ({ position: 'static', cursor: 'auto', fontSize: '16px', lineHeight: '20px' }),
    speechSynthesis: { cancel() {} },
    MutationObserver: class { observe() {} disconnect() {} takeRecords() { return []; } },
    MessageChannel: class { port1 = {}; port2 = { postMessage() {} }; },
    innerWidth: 720, innerHeight: 480,
  });
  for (const name of ['Document', 'Node', 'Element', 'HTMLElement', 'Text', 'ShadowRoot', 'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLSelectElement']) {
    scope[name] = dom[name];
  }
  // LinkeDOM implements the DOM order comparison, but some versions leave its numeric flags off Node.
  if (scope.Node.DOCUMENT_POSITION_FOLLOWING === undefined) {
    Object.defineProperty(scope.Node, 'DOCUMENT_POSITION_FOLLOWING', { value: 4, configurable: true });
  }
  scope.NodeFilter = { SHOW_ELEMENT: 1, SHOW_TEXT: 4, FILTER_ACCEPT: 1, FILTER_SKIP: 3, FILTER_REJECT: 2 };
  scope.addEventListener = dom.addEventListener.bind(dom);
  scope.removeEventListener = dom.removeEventListener.bind(dom);
  const window = {
    addEventListener: scope.addEventListener, removeEventListener: scope.removeEventListener,
    setTimeout: (fn, ms) => scope.setTimeout(fn, ms),
    innerWidth: scope.innerWidth, innerHeight: scope.innerHeight,
  };
  scope.window = scope.top = window;

  const overlay = {
    OVERLAY_TAG: 'pt-overlay',
    isFullscreen: () => false,
    deepActiveElement: () => document.activeElement,
    createOverlay: () => ({ root: document.createElement('div'), attach() {}, remove() {}, contains: () => false }),
  };
  const modules = new Map([['wxt/browser', { browser }], ['src/content/overlay', overlay]]);
  function load(id) {
    if (modules.has(id)) return modules.get(id);
    const exports = {};
    modules.set(id, exports);
    try {
      const factory = vm.compileFunction(sourceOf(revision, id), ['require', 'exports'], { parsingContext: scope, filename: id + '.ts' });
      factory(request => load(request.startsWith('.')
        ? path.posix.join(path.posix.dirname(id), request)
        : request.replace(/^@\//, 'src/')), exports);
      return exports;
    } catch (cause) {
      if (cause instanceof LoadError) throw cause;
      throw new LoadError('Could not initialize ' + id + ': ' + cause.message, { cause });
    }
  }
  function mount(html = '') {
    const root = document.createElement('article');
    root.innerHTML = html;
    document.body.replaceChildren(root);
    return root;
  }
  function focus(element) {
    Object.defineProperty(document, 'activeElement', { value: element, writable: true, configurable: true });
  }
  function hasModule(id) {
    if (!/^src\/(?:[\w-]+\/)*[\w-]+$/.test(id)) throw new LoadError('Unexpected module ' + id);
    return revision
      ? spawnSync('git', ['cat-file', '-e', revision + ':' + id + '.ts'], { cwd: project }).status === 0
      : fs.existsSync(path.join(project, id + '.ts'));
  }
  return { browser, scope, window, document, overlay, load, hasModule, mount, focus };
}

// Failure of a setup condition must never count as a historical bug caught by the property.
function requireFixture(condition, message) {
  if (!condition) throw new Error('Invalid fixture: ' + message);
}

module.exports = { fixture, requireFixture, LoadError, project };

