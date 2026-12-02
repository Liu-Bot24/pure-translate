import 'fake-indexeddb/auto';
import { expect, it, vi } from 'vitest';
import { UsageLog } from '../src/lib/usage-log';

it('a clear orders earlier retries before later increments, even when clearing also fails', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    for (const before of [1, 7]) for (const after of [0, 3]) for (const failClear of [false, true]) {
      await new UsageLog().clear();
      const log = new UsageLog();
      const open = vi.spyOn(indexedDB, 'open');
      const fail = (): never => { throw new Error('temporary storage failure'); };
      open.mockImplementationOnce(fail);
      if (failClear) open.mockImplementationOnce(fail);
      try {
        log.add({ stage: 'page', calls: before });
        const flushing = log.flush();
        const clearing = log.clear();
        if (after) log.add({ stage: 'page', calls: after });
        if (failClear) await expect(clearing).rejects.toThrow();
        else await clearing;
        await flushing;
        const total = (await log.since('2000-01-01')).reduce((n, r) => n + r.calls, 0);
        expect(total).toBe(after + (failClear ? before : 0));
      } finally {
        open.mockRestore();
      }
    }
  } finally {
    warn.mockRestore();
  }
});
