import { CancelledError } from './providers/types';

const MINUTE_MS = 60_000;

/** Caps parallel requests and evenly spaces them to a requests-per-minute budget. */
export class RateLimiter {
  private waiting: (() => void)[] = [];
  private running = 0;
  private nextSlot = 0;

  constructor(
    private concurrency: number,
    private rpm: number,
    private readonly now: () => number = Date.now,
    private readonly sleep: (ms: number) => Promise<unknown> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  ) {}

  configure(concurrency: number, rpm: number) {
    this.concurrency = concurrency;
    this.rpm = rpm;
    this.drain();
  }

  /** Runs a task in its turn. Stopped while it waits, it leaves the line and never runs. */
  async run<T>(task: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    if (signal?.aborted) throw new CancelledError();
    await new Promise<void>((resolve, reject) => {
      const start = () => {
        signal?.removeEventListener('abort', leave);
        resolve();
      };
      const leave = () => {
        const index = this.waiting.indexOf(start);
        if (index === -1) return;
        this.waiting.splice(index, 1);
        reject(new CancelledError());
      };
      signal?.addEventListener('abort', leave, { once: true });
      this.waiting.push(start);
      this.drain();
    });
    try {
      await this.pace(signal);
      if (signal?.aborted) throw new CancelledError();
      return await task();
    } finally {
      this.running--;
      this.drain();
    }
  }

  /** Waits for the next free moment under the budget; stopped meanwhile, it gives up its place at once. */
  private async pace(signal?: AbortSignal) {
    if (this.rpm <= 0 || signal?.aborted) return;
    const now = this.now();
    const before = this.nextSlot;
    const slot = Math.max(now, before);
    const booked = slot + MINUTE_MS / this.rpm;
    this.nextSlot = booked;
    if (slot <= now) return;
    let stop = () => undefined as void;
    const stopped = new Promise<void>((resolve) => {
      stop = resolve;
      signal?.addEventListener('abort', stop, { once: true });
    });
    try {
      await Promise.race([this.sleep(slot - now), stopped]);
    } finally {
      signal?.removeEventListener('abort', stop);
    }
    // Never used: the moment goes back to the next one in line, unless someone booked after it.
    if (signal?.aborted && this.nextSlot === booked) this.nextSlot = before;
  }

  private drain() {
    while (this.running < Math.max(1, this.concurrency) && this.waiting.length > 0) {
      this.running++;
      this.waiting.shift()!();
    }
  }
}
