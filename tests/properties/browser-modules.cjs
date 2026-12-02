// Compile a production TS module graph for execution in a blank Chromium page.
// Historical runs read blobs with git show. Only extension messaging is supplied by the test.
const { execFileSync } = require('node:child_process');
const { readFileSync } = require('node:fs');
const path = require('node:path').posix;
const ts = require('typescript');
const [revision, ...entries] = process.argv.slice(2);
const sources = new Map();
function compile(file) {
  if (sources.has(file)) return;
  if (!/^src\/[\w/-]+$/.test(file)) throw new Error('Unexpected module ' + file);
  const filename = file + '.ts';
  const source = revision === 'worktree' ? readFileSync(filename, 'utf8')
    : execFileSync('git', ['show', revision + ':' + filename], { encoding: 'utf8' });
  const { outputText } = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } });
  const deps = [];
  const code = outputText.replace(/require\("([^"]+)"\)/g, (call, name) => {
    if (name === 'wxt/browser') return call;
    const dependency = name.startsWith('.') ? path.join(path.dirname(file), name) : name.replace(/^@\//, 'src/');
    deps.push(dependency);
    return 'require(' + JSON.stringify(dependency) + ')';
  });
  sources.set(file, JSON.stringify(file) + ': (require, exports) => {\n' + code + '\n}');
  deps.forEach(compile);
}
entries.forEach(compile);
process.stdout.write(`(() => {
  const factories = {${[...sources.values()].join(',\n')}};
  const modules = new Map([['wxt/browser', {browser: window.fixtureBrowser}]]);
  window.loadModule = name => {
    if (!modules.has(name)) {
      const exported = {};
      modules.set(name, exported);
      factories[name](window.loadModule, exported);
    }
    return modules.get(name);
  };
})()`);
