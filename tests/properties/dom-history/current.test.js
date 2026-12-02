import { expect, it } from 'vitest';
import runner from './run.cjs';

for (const property of runner.properties) {
  const [sha, name] = property;
  it(sha + ' ' + name, async () => {
    const outcome = await runner.exercise(property);
    expect(outcome.error, runner.summary(outcome)).toBeUndefined();
    expect(outcome.failures).toEqual([]);
  });
}

