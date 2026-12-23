import { CUSTOM_STYLE_ELEMENT_ID, STYLE_ELEMENT_ID, TRANSLATION_TAG } from './model';
import { OVERLAY_TAG } from './overlay';

export interface PageChanges {
  arrived: Set<Element>;
  touched: Set<Node>;
  displaced: Set<Element>;
  detached: boolean;
  /** Elements whose contenteditable attribute was set, changed or removed. */
  editable: Set<Element>;
  /** Elements that switched into or out of aria-hidden="true". */
  ariaChanged: Set<Element>;
  scopeChanged: Set<Element>;
}

export interface ChangeTracker {
  start(root: Node): void;
  watch(root: ShadowRoot): void;
  add(element: Element): void;
  readonly pending: boolean;
  readonly scopePending: boolean;
  /** Reads what the page did up to this moment, without handing it over. */
  flush(): void;
  /** Runs our own writes: what the page did before them is read first, and their text edits are nobody else's. */
  writing(write: () => void): void;
  /** Hands over and clears what collected. Touched and arrived nodes no longer connected may be left out. */
  take(): PageChanges;
  stop(): void;
}

const OURS = `${TRANSLATION_TAG},${OVERLAY_TAG},style#${STYLE_ELEMENT_ID},style#${CUSTOM_STYLE_ELEMENT_ID}`;
const WATCHED: MutationObserverInit = {
  childList: true,
  characterData: true,
  // Only these attributes, so that other attribute churn on the page costs nothing.
  attributeFilter: ['contenteditable', 'slot', 'aria-hidden', 'href', 'role', 'inert', 'translate', 'class', 'open', 'hidden'],
  attributeOldValue: true,
  subtree: true,
};

const isElement = (node: Node): node is Element => node.nodeType === 1;
const isText = (node: Node): node is Text => node.nodeType === 3;

function connected<T extends Node>(nodes: Set<T>): Set<T> {
  for (const node of nodes) if (!node.isConnected) nodes.delete(node);
  return nodes;
}

export function createChangeTracker(options: {
  /** The page wrote this text node. */
  edited(node: Text): void;
  /** One of our elements that is in use, as opposed to a copy of one that the page made. */
  inUse(element: Element): boolean;
  changed(): void;
}): ChangeTracker {
  let arrived = new Set<Element>();
  let touched = new Set<Node>();
  let displaced = new Set<Element>();
  let editable = new Set<Element>();
  let ariaChanged = new Set<Element>();
  let scopeChanged = new Set<Element>();
  let ariaMenus = new WeakSet<Element>();
  let detached = false;

  /** True when the records held something of the page's doing. */
  function collect(records: MutationRecord[], ours = false): boolean {
    let found = false;
    for (const record of records) {
      const { type, target, addedNodes, removedNodes } = record;
      // Drop ordinary class churn before touching ancestors or scheduling scans.
      if (record.attributeName === 'class' &&
          /(?:^|\s)notranslate(?:\s|$)/.test(record.oldValue ?? '') ===
          (target as Element).classList.contains('notranslate')) continue;
      if ((isElement(target) ? target : target.parentElement)?.closest(OURS)) continue;
      if (type === 'characterData') {
        if (!isText(target) || ours) continue;
        options.edited(target);
        touched.add(target);
        found = true;
        continue;
      }
      if (type === 'attributes') {
        const element = target as Element;
        const name = record.attributeName;
        if (name === 'open' && element.localName !== 'details' && element.localName !== 'dialog') continue;
        if (name === 'class' || name === 'role' || name === 'translate' || name === 'inert' ||
            name === 'open' || name === 'hidden') {
          if (name !== 'class' && record.oldValue === element.getAttribute(name)) continue;
          // A former button can now be one inline fragment of its parent's
          // sentence. Release the old child as well as rescanning its parent.
          scopeChanged.add(element);
          arrived.add(element);
          touched.add(element);
          if (element.parentNode) touched.add(element.parentNode);
        } else if (name === 'href') {
          if (element.localName !== 'a' || element.getAttribute('href') === record.oldValue) continue;
          touched.add(element);
        } else if (record.attributeName === 'aria-hidden') {
          // Menus can keep their box and all their nodes when opened. Repeated writes, empty
          // decorations and SVG icons don't need a visibility scan.
          if ((record.oldValue === 'true') === (element.getAttribute('aria-hidden') === 'true')) continue;
          if (element.closest('svg')) continue;
          if (!element.shadowRoot && (!element.firstChild ||
              (element.firstChild === element.lastChild && element.firstElementChild?.localName === 'svg'))) continue;
          ariaChanged.add(element);
          ariaMenus.add(element);
        } else if (record.attributeName === 'slot') touched.add(target.parentNode ?? target);
        else editable.add(element);
        found = true;
        continue;
      }
      let source = false;
      for (const node of addedNodes) {
        if (isElement(node)) {
          if (node.matches(OURS) && (node.localName !== TRANSLATION_TAG || options.inUse(node))) continue;
          arrived.add(node);
        } else if (!isText(node)) continue;
        source = true;
      }
      for (const node of removedNodes) {
        if (isElement(node) && node.matches(OURS)) {
          if (node.localName !== TRANSLATION_TAG) continue;
          displaced.add(node);
          found = true;
        } else if (isElement(node) || isText(node)) {
          source = detached = true;
        }
      }
      if (source) {
        touched.add(target);
        found = true;
      }
    }
    return found;
  }

  const observer = new MutationObserver((records) => {
    if (collect(records)) options.changed();
  });

  function flush(): void {
    if (collect(observer.takeRecords())) options.changed();
  }

  function reset(): void {
    arrived = new Set();
    touched = new Set();
    displaced = new Set();
    editable = new Set();
    ariaChanged = new Set();
    scopeChanged = new Set();
    detached = false;
  }

  return {
    start: (root) => observer.observe(root, WATCHED),
    watch: (root) => observer.observe(root, WATCHED),
    add(element) {
      // An opening animation may release visibility or display after aria-hidden changed.
      // Only those menus need to split the surrounding paragraph again at actual reveal.
      if (ariaMenus.has(element)) ariaChanged.add(element);
      else arrived.add(element);
    },
    flush,
    writing(write) {
      flush();
      write();
      if (collect(observer.takeRecords(), true)) options.changed();
    },
    get pending() {
      return detached || arrived.size > 0 || touched.size > 0 || displaced.size > 0 || editable.size > 0 || ariaChanged.size > 0;
    },
    get scopePending() {
      return ariaChanged.size > 0 || scopeChanged.size > 0;
    },
    take() {
      collect(observer.takeRecords());
      const changes = {
        arrived: connected(arrived), touched: connected(touched), displaced, detached, editable,
        ariaChanged: connected(ariaChanged), scopeChanged: connected(scopeChanged),
      };
      reset();
      return changes;
    },
    stop() {
      observer.disconnect();
      ariaMenus = new WeakSet();
      reset();
    },
  };
}

/** The roots that are in the document and not inside another one of them, shadow trees included. */
export function topmost<T extends Element | ShadowRoot>(roots: Iterable<T>): T[] {
  const all = new Set<Node>(roots);
  const result: T[] = [];
  for (const root of all as Set<T>) {
    if (!root.isConnected) continue;
    let above: Node | null | undefined = root;
    do above = above.parentNode ?? (above as Partial<ShadowRoot>).host;
    while (above && !all.has(above));
    if (!above) result.push(root);
  }
  return result;
}
