export interface WorkQueue<T> {
  /** In the given order, ahead of what is still waiting; a task's returned children also go next, in order. */
  add(tasks: readonly T[]): void;
  run(): void;
  remove(match: (task: T) => boolean): void;
  clear(): void;
}

const SLICE_MS = 8;

export function createWorkQueue<T>(options: {
  work(task: T): readonly T[];
  beforeSlice(): void;
  paused(): boolean;
}): WorkQueue<T> {
  /** Next task last, so that taking one and putting tasks in front are both cheap. */
  let stack: T[] = [];
  let working = false;
  let posted = false;
  /** What the task at work removed: its children are held to the same. */
  let removed: ((task: T) => boolean)[] = [];

  // A message is a task of its own, so input and rendering get their turn between slices; unlike nested timers
  // it is not held back to 4ms.
  const channel = new MessageChannel();
  channel.port1.onmessage = () => {
    posted = false;
    run();
  };

  function add(tasks: readonly T[]): void {
    for (let index = tasks.length - 1; index >= 0; index--) stack.push(tasks[index] as T);
  }

  function run(): void {
    if (working || stack.length === 0 || options.paused()) return;
    working = true;
    try {
      options.beforeSlice();
      const end = performance.now() + SLICE_MS;
      do {
        removed = [];
        const children = options.work(stack.pop() as T);
        add(removed.length > 0 ? children.filter((child) => !removed.some((match) => match(child))) : children);
      } while (stack.length > 0 && performance.now() < end && !options.paused());
    } finally {
      // Also after a task threw: the error goes its way, the other tasks get their turn.
      working = false;
      if (stack.length > 0 && !posted && !options.paused()) {
        posted = true;
        channel.port2.postMessage(0);
      }
    }
  }

  return {
    add,
    run,
    remove(match) {
      stack = stack.filter((task) => !match(task));
      if (working) removed.push(match);
    },
    clear() {
      stack = [];
      if (working) removed.push(() => true);
    },
  };
}
