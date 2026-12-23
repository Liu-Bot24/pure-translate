export interface RevealWatch {
  /** Text left out for being invisible; told of once when it can be seen. */
  watch(element: Element): void;
  stop(): void;
}

/** Least ms between looks while signals keep coming. */
const GAP = 200;
/** What can change whether something is visible without a change to the page's nodes. */
const SIGNALS = ['click', 'focusin', 'pointerover', 'transitionrun', 'transitionend', 'animationstart', 'animationend'];
const LISTEN: AddEventListenerOptions = { capture: true, passive: true };

/**
 * An element hidden by visibility keeps its box, so no observer of boxes hears of it showing, and nothing here
 * polls for it. Attribute changes are watched on those elements and above them only, next to the few events that
 * come with such a change; after one, the styles of what waits are read in one go.
 */
export function createRevealWatch(options: { revealed(elements: Element[]): void }): RevealWatch {
  const waiting = new Set<Element>();
  let chained = new WeakSet<Element>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let cost = 0;

  const signal = (): void => {
    timer ??= setTimeout(look, Math.max(GAP, cost * 10));
  };
  const observer = new MutationObserver(signal);

  function rest(): void {
    observer.disconnect();
    chained = new WeakSet();
    for (const type of SIGNALS) removeEventListener(type, signal, LISTEN);
  }

  function look(): void {
    timer = undefined;
    const start = performance.now();
    const shown: Element[] = [];
    for (const element of waiting) {
      if (element.isConnected) {
        const style = getComputedStyle(element);
        if (style.visibility !== 'visible' || style.opacity === '0') continue;
        shown.push(element);
      }
      waiting.delete(element);
    }
    cost = performance.now() - start;
    if (waiting.size === 0) rest();
    if (shown.length > 0) options.revealed(shown);
  }

  return {
    watch(element) {
      if (waiting.has(element)) return;
      if (waiting.size === 0) for (const type of SIGNALS) addEventListener(type, signal, LISTEN);
      waiting.add(element);
      for (let at: Element | null = element; at && !chained.has(at); ) {
        chained.add(at);
        observer.observe(at, { attributes: true });
        const parent: Node | null = at.parentNode;
        at = parent instanceof ShadowRoot ? parent.host : parent instanceof Element ? parent : null;
      }
    },
    stop() {
      clearTimeout(timer);
      timer = undefined;
      waiting.clear();
      rest();
    },
  };
}
