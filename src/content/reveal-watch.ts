import { concealedByStyle } from './source-policy';

export interface RevealWatch {
  /** Text left out for being invisible; told of once when it can be seen. */
  watch(element: Element, waitForFont?: boolean): void;
  stop(): void;
}

/** Least ms between looks while signals keep coming. */
const GAP = 200;
/** What can change whether something is visible without a change to the page's nodes. */
const SIGNALS = ['click', 'focusin', 'pointerover', 'resize', 'transitionrun', 'transitionend', 'animationstart', 'animationend'];
const LISTEN: AddEventListenerOptions = { capture: true, passive: true };

/** Attaching an open shadow root does not mutate the light DOM. Watch a
 * bounded set of potential mounts, not the document or page APIs.
 * Inline elements report no size of their own, so share the parent's box. */
export function createLateRootWatch(opened: (root: ShadowRoot) => void) {
  const waiting = new Map<Element, Set<Element>>();
  let count = 0;
  let observer: ResizeObserver | undefined;
  let settle: ReturnType<typeof setTimeout> | undefined;
  const pending = new Map<Element, { box: Element; at: number }>();
  const placeholders = new Map<Element, Element>();
  const delay = 1200;

  // One timer, one deferred check per mount. Deadlines follow insertion
  // order, so a new card cannot inherit the tail of another card's wait.
  function checkDue() {
    settle = undefined;
    const now = performance.now();
    const due = new Set<Element>();
    for (const [host, { box, at }] of pending) {
      if (at > now + 8) {
        settle = setTimeout(checkDue, at - now);
        break;
      }
      pending.delete(host);
      due.add(box);
    }
    for (const box of due) check(box);
  }

  function checkAll() {
    for (const box of waiting.keys()) check(box);
  }

  function waitingForRoot(host: Element, box: Element) {
    if (!host.isConnected || host.shadowRoot || (host !== box && host.parentElement !== box)) return false;
    if (!host.firstElementChild) return true;
    // Registration can precede an asynchronous attachShadow. Give the
    // component its initial grace period even if it is already defined.
    return host.localName !== 'div' && (pending.has(host) ||
      (host.childElementCount === 1 && !host.matches(':defined')));
  }

  function check(box: Element) {
    const hosts = waiting.get(box);
    if (!hosts) return;
    for (const host of hosts) {
      if (waitingForRoot(host, box)) continue;
      pending.delete(host);
      placeholders.delete(host);
      hosts.delete(host);
      count--;
      if (host.isConnected && host.shadowRoot) opened(host.shadowRoot);
    }
    if (!hosts.size) {
      observer?.unobserve(box);
      waiting.delete(box);
    }
  }

  return {
    watch(host: Element, inline: boolean) {
      if (count >= 256 || typeof ResizeObserver === 'undefined') return;
      // Leave capacity for named mounts and custom elements on skeleton-heavy pages.
      if (count >= 64 && host.localName === 'div' && !host.id) return;
      if (host.firstElementChild && placeholders.size >= 32) {
        // A fixed-size component can finish in light DOM after its one
        // check. Reclaim an obsolete entry on demand without polling.
        for (const [other, box] of placeholders) {
          if (!waitingForRoot(other, box)) {
            check(box);
            break;
          }
        }
        if (placeholders.size >= 32) return;
      }
      const box = inline && host.parentElement ? host.parentElement : host;
      let hosts = waiting.get(box);
      if (!hosts) {
        observer ??= new ResizeObserver(entries => entries.forEach(entry => check(entry.target)));
        waiting.set(box, (hosts = new Set()));
        observer.observe(box);
      }
      if (!hosts.has(host)) {
        hosts.add(host);
        count++;
        if (host.firstElementChild) placeholders.set(host, box);
        pending.set(host, { box, at: performance.now() + delay });
        settle ??= setTimeout(checkDue, delay);
      }
    },
    releaseDetached: checkAll,
    stop() {
      clearTimeout(settle);
      settle = undefined;
      pending.clear();
      placeholders.clear();
      observer?.disconnect();
      waiting.clear();
      count = 0;
    },
  };
}

/**
 * An element hidden by visibility keeps its box, so no observer of boxes hears of it showing, and nothing here
 * polls for it. Attribute changes are watched on those elements and above them only, next to the few events that
 * come with such a change; after one, the styles of what waits are read in one go.
 */
export function createRevealWatch(options: { revealed(elements: Element[]): void }): RevealWatch {
  const waiting = new Set<Element>();
  const zeroFont = new WeakSet<Element>();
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
        if (style.display === 'none' || style.visibility !== 'visible' || concealedByStyle(style) ||
            (zeroFont.has(element) && style.fontSize === '0px')) continue;
        shown.push(element);
      }
      waiting.delete(element);
      zeroFont.delete(element);
    }
    cost = performance.now() - start;
    if (waiting.size === 0) rest();
    if (shown.length > 0) options.revealed(shown);
  }

  return {
    watch(element, waitForFont = false) {
      if (waiting.has(element)) return;
      if (waitForFont) zeroFont.add(element);
      else zeroFont.delete(element);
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
