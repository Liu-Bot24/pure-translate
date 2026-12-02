const { execFileSync } = require('node:child_process');
const { fixture, LoadError, project } = require('./fixture.cjs');
const properties = [
  ...require('./controls.cjs'), ...require('./presenter.cjs').cases,
  ...require('./page-rendering.cjs'), ...require('./page-requests.cjs'), ...require('./viewport.cjs'),
  ...require('./player-history.cjs').cases,
];
const base = '2e234c6';
const caseCount = 12;

async function exercise(property, revision = null) {
  const env = fixture(revision);
  const failures = [];
  for (let n = 0; n < caseCount; n++) {
    try {
      await property[2](env, n);
    } catch (cause) {
      if (cause.code === 'ERR_ASSERTION') {
        failures.push({ n, message: cause.message });
        continue;
      }
      // A missing API, broken setup, or source-import failure is never a successful historical replay.
      return { failures, error: { n, stage: cause instanceof LoadError ? 'LOAD ERROR' : 'HARNESS ERROR', message: cause.message } };
    }
  }
  return { failures };
}

function summary(result) {
  if (result.error) return result.error.stage + ' at case ' + result.error.n + ': ' + result.error.message;
  const failures = result.failures.length;
  return failures ? 'RED ' + failures + '/' + caseCount + ' failed' : 'GREEN ' + caseCount + '/' + caseCount;
}

async function main(args) {
  const historical = args[0] === '--history';
  if (args.length && !historical) throw new Error('Usage: node tests/properties/dom-history/run.cjs [--history [fix-sha ...]]');
  const requested = args.slice(1);
  const selected = requested.length ? requested.map(id => {
    const match = /^[a-f0-9]{7,40}$/.test(id) && properties.find(([sha]) => {
      if (id === sha) return true;
      if (!id.startsWith(sha)) return false;
      const full = execFileSync('git', ['rev-parse', '--verify', sha + '^{commit}'], { cwd: project, encoding: 'utf8' }).trim();
      return full.startsWith(id);
    });
    if (!match) throw new Error('Unknown fix SHA ' + id);
    return match;
  }) : properties;
  let wrong = 0, errors = 0;
  for (const property of selected) {
    const [sha, name] = property;
    const steps = historical ? [['parent', sha + '^'], ['fix', sha], ['base', base]] : [['worktree', null]];
    const labels = [];
    let valid = true;
    for (const [label, revision] of steps) {
      const result = await exercise(property, revision);
      labels.push(label + ' ' + summary(result));
      if (result.error) { errors++; valid = false; }
      else if ((result.failures.length > 0) !== (label === 'parent')) { wrong++; valid = false; }
      if ((label === 'parent' || !valid) && result.failures.length) {
        const first = result.failures[0];
        labels[labels.length - 1] += ' [case ' + first.n + ': ' + first.message.replace(/\s+/g, ' ').slice(0, 180) + ']';
      }
    }
    console.log(sha + ' ' + name + ' | ' + labels.join(' | '));
  }
  console.log(selected.length + ' properties, ' + errors + ' loading/harness errors, ' + wrong + ' unexpected outcomes');
  process.exitCode = errors ? 2 : wrong ? 1 : 0;
}

if (require.main === module) main(process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = 2; });

module.exports = { properties, exercise, summary };

