import { composedContains, parentAcross } from './player-boundary';

export interface ViewportGate {
  /** Report target once when it comes within marginPx above/below the viewport. */
  wait(target: Element): void;
  forget(target: Element): void;
  /** Report a display:none element once it is shown and in view. */
  whenShown(element: Element): void;
  /** The page changed. May be called often. */
  pageChanged(): void;
  /** Lets go of whenShown-only elements that left the document, and of shadow trees that are gone and hold no
      target any more. Waiting targets stay until forget. Cheap: call it after removals. */
  releaseDetached(): void;
  stop(): void;
}

/*
 * An IntersectionObserver is exact but taxes every frame for each target it holds. So only up to DIRECT targets
 * are observed outright. Beyond that the observer holds a window: the targets whose boxes lie within the visible
 * stretch and one more of its height (the slack) on either side. Inside the window the observer reports with
 * its usual precision, clipping and nested scrollers included. Keeping the window right takes two kinds of look:
 *
 * A sweep reads the box of every waiting target and redraws the window. It also notes where a spread of them,
 * the guards, are. Sweeps run after what can move anything anywhere (a nested scroller scrolling, resizing, a
 * click), then at growing intervals up to IDLE for what happens without any signal (class changes, animations),
 * and when a glance says so.
 *
 * A glance is what the frequent signals get (pageChanged, the document scrolling, the window reporting, new
 * targets): it places the new targets and those that had no box (hidden, or out of the document), and reads the
 * guards. As long as no guard, nor the visible stretch, is off by more than half the slack since the last sweep,
 * the page has not shifted enough to carry an unobserved target into view, and the window stands. Otherwise a
 * sweep follows at once. What a glance cannot see is a single rendered target put somewhere else while everything
 * around the guards stays put; the next sweep finds it.
 *
 * No animation frames or resize watches. Changes on display:none wrappers are observed
 * separately because a wrapper switched to display:contents never intersects on its own.
 */
const DIRECT = 400;
/** Least ms between looks while signals keep coming. */
const GAP = 160;
/** Ms from a signalled sweep to the next one, doubling up to IDLE. */
const QUICK = 400;
const IDLE = 2500;
const GUARDS = 128;
const GLANCE = 1;
const SWEEP = 2;
const LISTEN: AddEventListenerOptions = { capture: true, passive: true };

export function createViewportGate(options: {
  marginPx: number;
  reached(targets: Element[]): void;
  shown(elements: Element[], boxless?: boolean): void;
}): ViewportGate {
  const margin = options.marginPx;
  const settings: IntersectionObserverInit = { rootMargin: `${margin}px 0px` };
  /** Every element not yet reported, and whether the observer holds it. */
  const waiting = new Map<Element, boolean>();
  /** Elements registered with whenShown, and those of them that wait() does not hold as well. */
  const concealed = new Set<Element>();
  const shownOnly = new Set<Element>();
  let stops = 0;
  /** Targets enlisted since the last look, and targets that had no box when last read. */
  let fresh: Element[] = [];
  const boxless = new Set<Element>();
  /** Shadow trees listened to, as their scroll events do not reach the window: how many targets and listened
      inner trees each one has, and the listened tree around it. And the tree each target inside one is in. */
  const shadows = new Map<ShadowRoot, { users: number; outer: ShadowRoot | null }>();
  const homes = new Map<Element, ShadowRoot>();
  let guards: Element[] = [];
  let guardBoxes: DOMRect[] = [];
  /** The visible stretch at the last sweep, and the window drawn around it. */
  let stretch: [top: number, bottom: number] = [0, 0];
  let slack = 0;

  let sweeping = false;
  /** The look that signals have asked for, and whether it is already on its way. */
  let wanted = 0;
  let pending = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let lastLook = 0;
  let lookCost = 0;
  let sweepDue = 0;
  let pause = QUICK;

  const observer = new IntersectionObserver((entries) => {
    const reached: Element[] = [];
    const shown: Element[] = [];
    for (const { target, isIntersecting } of entries) {
      if (!isIntersecting || !waiting.has(target)) continue;
      if (!shownOnly.has(target)) reached.push(target);
      if (concealed.has(target)) shown.push(target);
      drop(target);
    }
    if (reached.length + shown.length === 0) return;
    relax();
    signal(GLANCE);
    // The books are closed before anyone is told, so a callback may register, forget or stop as it likes.
    const run = stops;
    try {
      if (reached.length > 0) options.reached(reached);
    } finally {
      if (shown.length > 0 && run === stops) options.shown(shown);
    }
  }, settings);
  // An element which becomes display:contents has no intersection of its
  // own. A disclosure can change several levels up, including on a shadow host. Keep
  // the reverse lookup local to hidden wrappers, never rescan the page.
  const byParent = new Map<Element, Set<Element>>();
  const parentsOf = new Map<Element, Element[]>();
  const visibilityAttributes = { attributeFilter: ['class', 'style', 'hidden', 'data-state', 'aria-expanded'] };
  const contents = new MutationObserver(records => {
    const changed = new Set<Element>();
    for (const { target } of records) {
      if (!(target instanceof Element) || !target.isConnected) continue;
      if (concealed.has(target)) changed.add(target);
      for (const child of byParent.get(target) ?? []) if (composedContains(target, child)) changed.add(child);
    }
    const revealed = [...changed].filter(el => getComputedStyle(el).display === 'contents' && !el.hasAttribute('hidden'));
    for (const el of revealed) drop(el);
    if (revealed.length) {
      relax();
      options.shown(revealed, true);
    }
  });

  /** In a frame only the observer knows which part a parent shows: see visibleStretch. */
  const probe = new IntersectionObserver((entries) => {
    // One probe, one look: left observed, it would answer again whenever the frame crosses the viewport's edge.
    probe.disconnect();
    look(entries[entries.length - 1]);
  }, settings);

  /** A frame out of the parent's sight hears nothing of being scrolled into it; this says so at once. */
  const entering = new IntersectionObserver((entries) => {
    if (!entries[entries.length - 1]?.isIntersecting) return;
    entering.disconnect();
    signal(SWEEP);
  }, settings);

  const onScroll = (event: Event): void => signal(event.target === document ? GLANCE : SWEEP);
  const onUpset = (): void => signal(SWEEP);

  function listenInside(target: Element): void {
    // Once a target: the one that starts sweeping is met among the earlier ones as well.
    if (homes.has(target)) return;
    const home = target.getRootNode();
    if (!(home instanceof ShadowRoot)) return;
    homes.set(target, home);
    for (let tree = home; ; ) {
      const known = shadows.get(tree);
      if (known) return void known.users++;
      const around = tree.host.getRootNode();
      const outer = around instanceof ShadowRoot ? around : null;
      shadows.set(tree, { users: 1, outer });
      tree.addEventListener('scroll', onUpset, LISTEN);
      if (!outer) return;
      tree = outer;
    }
  }

  /** Lets go of an element altogether. */
  function drop(target: Element): void {
    if (waiting.get(target)) observer.unobserve(target);
    waiting.delete(target);
    const parents = parentsOf.get(target);
    if (parents) {
      for (const parent of parents) {
        const children = byParent.get(parent);
        children?.delete(target);
        if (!children?.size) byParent.delete(parent);
      }
      parentsOf.delete(target);
    }
    if (concealed.delete(target) && !concealed.size) contents.disconnect();
    shownOnly.delete(target);
    const home = homes.get(target);
    if (!home) return;
    homes.delete(target);
    const tree = shadows.get(home);
    if (tree) tree.users--;
  }

  function enlist(target: Element): void {
    if (waiting.has(target)) return;
    const direct = !sweeping && waiting.size < DIRECT;
    waiting.set(target, direct);
    if (direct) return observer.observe(target);
    if (!sweeping) {
      sweeping = true;
      sweepDue = 0;
      addEventListener('scroll', onScroll, LISTEN);
      addEventListener('resize', onUpset, LISTEN);
      addEventListener('click', onUpset, LISTEN);
      document.addEventListener('visibilitychange', onUpset);
      for (const earlier of waiting.keys()) listenInside(earlier);
    }
    listenInside(target);
    fresh.push(target);
    signal(GLANCE);
  }

  /** Back to observing everything once few enough targets are left. */
  function relax(): void {
    if (!sweeping || waiting.size > DIRECT / 2) return;
    endSweeping();
    for (const [target, observed] of waiting) {
      if (observed) continue;
      waiting.set(target, true);
      observer.observe(target);
    }
  }

  function endSweeping(): void {
    sweeping = pending = false;
    wanted = 0;
    clearTimeout(timer);
    probe.disconnect();
    entering.disconnect();
    removeEventListener('scroll', onScroll, LISTEN);
    removeEventListener('resize', onUpset, LISTEN);
    removeEventListener('click', onUpset, LISTEN);
    document.removeEventListener('visibilitychange', onUpset);
    for (const tree of shadows.keys()) tree.removeEventListener('scroll', onUpset, LISTEN);
    shadows.clear();
    homes.clear();
    boxless.clear();
    fresh = [];
    guards = [];
  }

  function signal(kind: number): void {
    if (!sweeping) return;
    wanted = Math.max(wanted, kind);
    if (pending) return;
    pending = true;
    clearTimeout(timer);
    // Never at once: the caller may be in the middle of writing. Huge pages look less often, so that looking
    // stays a small share of the time.
    timer = setTimeout(startLook, lastLook + Math.max(GAP, lookCost * 10) - performance.now());
  }

  function startLook(): void {
    if (document.hidden) {
      // Showing again signals a sweep.
      pending = false;
    } else if (window === top) {
      look(undefined);
    } else {
      pending = true;
      probe.observe(document.documentElement);
    }
  }

  /**
   * The vertical stretch of this document's client area that can intersect the observer's root. In the top
   * document that is the viewport and its margins. In a frame it is the part a parent shows, which only an
   * observer knows: it clips the root element's box to it, and that box usually covers the frame's viewport.
   */
  function visibleStretch(entry: IntersectionObserverEntry | undefined): [top: number, bottom: number] {
    const box = entry?.boundingClientRect;
    if (!entry || !box || box.top > 0 || box.left > 0 || box.bottom < innerHeight || box.right < innerWidth) {
      return [-margin, innerHeight + margin];
    }
    if (!entry.isIntersecting) return [0, -1];
    const seen = entry.intersectionRect;
    return [seen.top > 0 ? seen.top : -margin, seen.bottom < innerHeight ? seen.bottom : innerHeight + margin];
  }

  /** Reads a target's box and has the observer hold the target exactly while it is inside the window. */
  function place(target: Element, observed: boolean): void {
    let near = false;
    if (slack > 0) {
      const box = target.getBoundingClientRect();
      if (box.width > 0 || box.height > 0 || box.top !== 0 || box.left !== 0 || target.getClientRects().length > 0) {
        near =
          box.bottom >= stretch[0] - slack &&
          box.top <= stretch[1] + slack &&
          box.right >= -innerWidth &&
          box.left <= 2 * innerWidth;
      } else {
        // All zeros and no client rects: not rendered, or not in the document.
        boxless.add(target);
      }
    }
    if (near === observed) return;
    waiting.set(target, near);
    if (near) observer.observe(target);
    else observer.unobserve(target);
  }

  function sweep(visible: [top: number, bottom: number]): void {
    stretch = visible;
    slack = Math.max(0, visible[1] - visible[0]);
    boxless.clear();
    guards = [];
    guardBoxes = [];
    const every = Math.ceil(waiting.size / GUARDS);
    let index = 0;
    for (const [target, observed] of waiting) {
      place(target, observed);
      if (slack > 0 && index++ % every === 0) {
        guards.push(target);
        guardBoxes.push(target.getBoundingClientRect());
      }
    }
  }

  /** True while the visible stretch and the guards are about where the last sweep found them. */
  function steady(visible: [top: number, bottom: number]): boolean {
    const tolerance = slack / 2;
    if (Math.abs(visible[0] - stretch[0]) > tolerance || Math.abs(visible[1] - stretch[1]) > tolerance) return false;
    return guards.every((guard, index) => {
      const now = guard.getBoundingClientRect();
      const then = guardBoxes[index]!;
      return Math.abs(now.top - then.top) <= tolerance && Math.abs(now.left - then.left) <= tolerance;
    });
  }

  function look(entry: IntersectionObserverEntry | undefined): void {
    pending = false;
    if (!sweeping) return;
    const start = performance.now();
    const visible = visibleStretch(entry);
    if (wanted === SWEEP || start >= sweepDue - 5 || !steady(visible)) {
      sweep(visible);
      pause = wanted === SWEEP ? QUICK : Math.min(pause * 2, IDLE);
      sweepDue = start + pause;
    } else {
      const again = [...boxless, ...fresh];
      boxless.clear();
      for (const target of again) if (waiting.get(target) === false) place(target, false);
    }
    fresh = [];
    wanted = 0;
    if (entry && !entry.isIntersecting) entering.observe(document.documentElement);
    lastLook = performance.now();
    lookCost = lastLook - start;
    clearTimeout(timer);
    timer = setTimeout(startLook, sweepDue - lastLook);
  }

  return {
    wait(target) {
      shownOnly.delete(target);
      enlist(target);
    },
    forget(target) {
      // Withdraws wait() alone: an element also registered with whenShown stays for that.
      if (concealed.has(target)) return void shownOnly.add(target);
      drop(target);
      relax();
    },
    releaseDetached() {
      for (const element of shownOnly) if (!element.isConnected) drop(element);
      // Letting go of an inner tree may free the one around it, whichever of them was listened to first.
      for (let again = true; again; ) {
        again = false;
        for (const [tree, { users, outer }] of shadows) {
          if (users > 0 || tree.isConnected) continue;
          tree.removeEventListener('scroll', onUpset, LISTEN);
          shadows.delete(tree);
          const around = outer && shadows.get(outer);
          if (!around) continue;
          around.users--;
          again = true;
        }
      }
      relax();
    },
    whenShown(element) {
      if (!waiting.has(element)) shownOnly.add(element);
      if (!concealed.has(element) && element.childNodes.length) {
        contents.observe(element, visibilityAttributes);
        const parents: Element[] = [];
        for (let at = parentAcross(element); at && parents.length < 8; at = parentAcross(at)) {
          if (parents.length && (at === document.body || at === document.documentElement)) break;
          let siblings = byParent.get(at);
          if (!siblings) {
            byParent.set(at, (siblings = new Set()));
            contents.observe(at, visibilityAttributes);
          }
          siblings.add(element);
          parents.push(at);
        }
        if (parents.length) parentsOf.set(element, parents);
      }
      concealed.add(element);
      enlist(element);
    },
    pageChanged: () => signal(GLANCE),
    stop() {
      stops++;
      if (sweeping) endSweeping();
      observer.disconnect();
      contents.disconnect();
      byParent.clear();
      parentsOf.clear();
      waiting.clear();
      concealed.clear();
      shownOnly.clear();
    },
  };
}
