import { type MarkupNode, parseMarkup } from '../lib/markup';
import { HIDE_ATTRIBUTE, type Passage, TRANSLATION_TAG } from './model';

export interface Appearance {
  language: { code: string; rtl?: boolean };
  style: string;
  translationOnly: boolean;
  fontScale: number;
}

export type View =
  | { kind: 'waiting' }
  | { kind: 'translation'; value: string }
  | { kind: 'error'; label: string; detail: string };

export interface Output {
  readonly element: HTMLElement | null;
  passage: Passage;
  /** A rescan found the same passage, possibly with other nodes. Source this output hid and that is no longer
      in the passage comes back. Shows up in the DOM with the next update. */
  rebind(passage: Passage): void;
}

export interface Presenter {
  open(passage: Passage, onRetry: () => void): Output;
  /** null removes the element and restores the source. One call may hold thousands of changes. */
  update(changes: Iterable<readonly [Output, View | null]>): void;
  outputOf(element: Element): Output | undefined;
  /** A node's text as the page wrote it, also while emptied by us. */
  readText(node: Text): string;
  /** The page wrote this text node: what it holds now is all there is to it. */
  pageEdited(node: Text): void;
  /** A translation the page copied along with its own markup: taken out, and the source copied with it shown.
      One that is the only readable form of what was copied stays. */
  releaseCopy(element: Element): void;
}

type Styled = Element & ElementCSSInlineStyle;

/** What a host looked like before it was collapsed. */
interface Metrics {
  host: Styled;
  fontSize: number;
  lineHeight: string;
  /** Whether the page had a style attribute on it, empty or not. */
  styled: boolean;
  /** Our custom properties: the value we set, and the declaration of that name the page itself had inline. */
  spacing: [name: string, ours: string, pageValue: string, pagePriority: string][];
}

class State implements Output {
  element: HTMLElement | null = null;
  /** What the element holds, and whether that includes media. */
  shown: View | null = null;
  media = false;
  /** Rebound to a passage whose copied elements differ. */
  stale = false;
  /** Source nodes this output hides, and the passage they were taken from. */
  hidden: (Element | Text)[] = [];
  hiddenFor: Passage | null = null;
  metrics: Metrics | null = null;
  sizing = '';
  /** Where the output goes as the page stands at the write, see slotOf and wholeHost: both can change under it. */
  slot: string | null = null;
  whole: Styled | null = null;

  constructor(
    public passage: Passage,
    readonly onRetry: () => void,
  ) {}

  rebind(passage: Passage): void {
    this.stale ||= !sameSources(passage, this.passage);
    this.passage = passage;
  }
}

/** True when a translation is built from the same elements for both passages, whatever their nodes are. */
function sameSources(a: Passage, b: Passage): boolean {
  if (a.envelope !== b.envelope || a.parts.size !== b.parts.size) return false;
  for (const [id, part] of a.parts) {
    const other = b.parts.get(id);
    if (other?.element !== part.element || other.atom !== part.atom || other.media !== part.media) return false;
  }
  return true;
}

/** The slot the passage's source is assigned to by name, which the translation then has to share to be rendered. */
function slotOf(passage: Passage): string | null {
  for (let index = passage.nodes.length - 1; index >= 0; index--) {
    const node = passage.nodes[index] as Node;
    if (node.nodeType === 1) return (node as Element).getAttribute('slot');
  }
  return null;
}

/**
 * The host that is collapsed as a whole, if this passage is shown that way in translation-only display. Not a
 * shadow host: its children are rendered inside its shadow tree, where collapsing the host would take the
 * translation along or miss the source, so there the source nodes are hidden one by one.
 */
function wholeHost({ host, fillsHost }: Passage, slot: string | null): Styled | null {
  return fillsHost && host.nodeType === 1 && slot === null && !hasShadow(host as Element) ? (host as Styled) : null;
}

/** The browser lets an extension see a closed shadow root as well. */
function hasShadow(element: Element): boolean {
  if (element.shadowRoot) return true;
  const dom = (globalThis as { chrome?: { dom?: { openOrClosedShadowRoot?(element: Element): ShadowRoot | null } } }).chrome?.dom;
  return element instanceof HTMLElement && !!dom?.openOrClosedShadowRoot?.(element);
}

function hasMedia(passage: Passage): boolean {
  for (const part of passage.parts.values()) if (part.media) return true;
  return false;
}

function sameView(a: View | null, b: View): boolean {
  if (a?.kind !== b.kind) return false;
  if (b.kind === 'translation') return b.value === (a as typeof b).value;
  return b.kind === 'waiting' || (b.label === (a as typeof b).label && b.detail === (a as typeof b).detail);
}

function setAttribute(element: Element, name: string, value: string | null): void {
  if (element.getAttribute(name) === value) return;
  if (value === null) element.removeAttribute(name);
  else element.setAttribute(name, value);
}

/** Removes a style attribute that our edits left empty. Reading it first is needed: Chromium writes the attribute
    lazily after style edits, and removing it before that leaves `style=""` behind. */
function dropEmptyStyle(element: Element): void {
  if (element.getAttribute('style') === '') element.removeAttribute('style');
}

function neutralize(element: Element): void {
  for (const name of element.getAttributeNames()) {
    if (name === 'id' || name === HIDE_ATTRIBUTE || name.startsWith('on')) element.removeAttribute(name);
  }
}

/** On a translation that is the only readable form of its source: that source is text we emptied. */
const ALONE = 'data-pt-alone';

/** Elements that would run, load or take input a second time, and our own: never part of a copy. */
const LIVE =
  'script,template,iframe,frame,object,embed,video,audio,input,textarea,select,button,meter,progress,' + TRANSLATION_TAG;

/** A copy of a page element that cannot be mistaken for it or do anything; null for an element that is left out. */
function copy(source: Element, deep: boolean): Element | null {
  if (source.matches(LIVE)) return null;
  // Live elements inside are never cloned, not even to be thrown away: a cloned media element starts loading.
  const whole = deep && !source.querySelector(LIVE);
  const clone = source.cloneNode(whole) as Element;
  neutralize(clone);
  if (whole) {
    for (const inner of clone.querySelectorAll('*')) neutralize(inner);
  } else if (deep) {
    for (const child of source.childNodes) {
      const inner = child.nodeType === 1 ? copy(child as Element, true) : child.cloneNode();
      if (inner) clone.appendChild(inner);
    }
  }
  return clone;
}

function renderTranslation(passage: Passage, value: string, media: boolean): Node {
  const { parts, envelope } = passage;
  const placed = new Set<number>();
  /** Appends the copy and returns it; where an element is left out, what belongs inside goes to the parent. */
  const put = (parent: Element | DocumentFragment, element: Element, deep: boolean): Element | DocumentFragment => {
    const clone = copy(element, deep);
    return clone ? parent.appendChild(clone) : parent;
  };
  const build = (nodes: MarkupNode[], parent: Element | DocumentFragment): void => {
    for (const node of nodes) {
      if (node.type === 'text') {
        parent.appendChild(document.createTextNode(node.text));
        continue;
      }
      const part = parts.get(node.id);
      if (!part) continue;
      const children = node.type === 'group' ? node.children : [];
      if (!part.atom) {
        build(children, put(parent, part.element, false));
        continue;
      }
      // An atom is copied once, however the translator repeated or wrapped it.
      if (!placed.has(node.id) && (media || !part.media)) put(parent, part.element, true);
      placed.add(node.id);
      build(children, parent);
    }
  };
  const top = document.createDocumentFragment();
  const root = envelope ? put(top, envelope, false) : top;
  build(
    parseMarkup(value, (id) => parts.has(id)),
    root,
  );
  for (const [id, part] of parts) {
    if (!part.atom || part.media || placed.has(id)) continue;
    const clone = copy(part.element, true);
    if (clone) root.append(' ', clone);
  }
  return top;
}

function renderView(passage: Passage, view: View, media: boolean): Node {
  if (view.kind === 'translation') return renderTranslation(passage, view.value, media);
  if (view.kind === 'waiting') return document.createElement('pt-spinner');
  const error = document.createElement('pt-error');
  error.textContent = view.label;
  error.title = view.detail;
  return error;
}

function measure(host: Styled): Metrics {
  const style = getComputedStyle(host);
  // The style map keeps `auto` and percentages, where getComputedStyle would freeze them at today's pixels.
  const map = host.computedStyleMap();
  const styled = host.hasAttribute('style');
  return {
    host,
    fontSize: parseFloat(style.fontSize),
    lineHeight: style.lineHeight,
    styled,
    spacing: (['margin', 'padding'] as const).map((property) => {
      const name = `--pt-${property}`;
      const pageValue = styled ? host.style.getPropertyValue(name) : '';
      const pagePriority = pageValue ? host.style.getPropertyPriority(name) : '';
      return [name, String(map.get(property) ?? style[property]), pageValue, pagePriority];
    }),
  };
}

function place(element: HTMLElement, { host, nodes, fillsHost }: Passage): void {
  if (fillsHost) {
    if (host.lastChild !== element) host.appendChild(element);
    return;
  }
  const last = nodes[nodes.length - 1];
  if (last?.parentNode && last.nextSibling !== element) last.parentNode.insertBefore(element, last.nextSibling);
}

export function createPresenter(appearance: () => Appearance): Presenter {
  const outputs = new WeakMap<Element, State>();
  /** Text we emptied, with what it held. */
  const originals = new WeakMap<Text, string>();
  /** Elements hidden by us, as opposed to copies the page made of such. */
  const hiding = new WeakSet<Element>();

  const onClick = (event: Event): void => {
    const state = outputs.get(event.currentTarget as Element);
    if (state?.shown?.kind !== 'error') return;
    event.preventDefault();
    event.stopPropagation();
    state.onRetry();
  };

  function hide(node: Element | Text): void {
    if (node.nodeType === 1) {
      (node as Element).setAttribute(HIDE_ATTRIBUTE, '');
      hiding.add(node as Element);
    } else if ((node as Text).data !== '') {
      originals.set(node as Text, (node as Text).data);
      (node as Text).data = '';
    }
  }

  function reveal(node: Element | Text, metrics: Metrics | null): void {
    if (node.nodeType === 1) {
      (node as Element).removeAttribute(HIDE_ATTRIBUTE);
      hiding.delete(node as Element);
      if (node !== metrics?.host) return;
      // Back to the page's own declarations, unless the page has written others since: ours never carry a priority.
      const { style } = metrics.host;
      let emptied = false;
      for (const [name, ours, pageValue, pagePriority] of metrics.spacing) {
        if (style.getPropertyValue(name) !== ours || style.getPropertyPriority(name) !== '') continue;
        if (pageValue) {
          style.setProperty(name, pageValue, pagePriority);
        } else {
          style.removeProperty(name);
          emptied = true;
        }
      }
      if (emptied && !metrics.styled) dropEmptyStyle(metrics.host);
      return;
    }
    const text = originals.get(node as Text);
    originals.delete(node as Text);
    // Anything but the emptiness we left is newer text of the page.
    if (text === undefined || (node as Text).data !== '') return;
    (node as Text).data = text;
  }

  /** Hides the source of a passage shown translation-only, and brings back what is no longer to be hidden. */
  function conceal(state: State, only: boolean, measured: Metrics | null): void {
    const passage = only ? state.passage : null;
    if (state.hiddenFor === passage) return;
    const host = passage && state.whole;
    const isSource = (node: Node): node is Element | Text => node.nodeType === 1 || node.nodeType === 3;
    const wanted = !passage ? [] : host ? [host] : passage.nodes.filter(isSource);
    const keep = new Set<Node>(wanted);
    for (const node of state.hidden) if (!keep.has(node)) reveal(node, state.metrics);
    for (const node of wanted) hide(node);
    if (measured) {
      for (const [name, ours] of measured.spacing) measured.host.style.setProperty(name, ours);
      state.metrics = measured;
    } else if (!host) {
      state.metrics = null;
    }
    state.hidden = wanted;
    state.hiddenFor = passage;
  }

  function createElement(state: State): HTMLElement {
    const element = document.createElement(TRANSLATION_TAG);
    element.setAttribute('translate', 'no');
    element.addEventListener('click', onClick);
    outputs.set(element, state);
    return element;
  }

  return {
    open: (passage, onRetry) => new State(passage, onRetry),

    update(changes) {
      const look = appearance();
      const batch: [State, View | null, Metrics | null][] = [];
      // Every style read comes before the first write, so the batch costs one style pass.
      for (const [output, view] of changes) {
        const state = output as State;
        if (view) {
          state.slot = slotOf(state.passage);
          state.whole = wholeHost(state.passage, state.slot);
        }
        const host = look.translationOnly && view?.kind === 'translation' ? state.whole : null;
        batch.push([state, view, host && state.metrics?.host !== host ? measure(host) : null]);
      }
      for (const [state, view, measured] of batch) {
        if (!view) {
          if (state.element) {
            outputs.delete(state.element);
            state.element.remove();
          }
          state.element = state.shown = null;
          state.sizing = '';
          conceal(state, false, null);
          continue;
        }
        const { passage } = state;
        const element = (state.element ??= createElement(state));
        setAttribute(element, 'lang', look.language.code);
        setAttribute(element, 'dir', look.language.rtl ? 'rtl' : 'auto');
        setAttribute(element, 'data-pt-style', look.style);
        setAttribute(element, 'data-pt-inline', passage.sameLine ? '' : null);
        setAttribute(element, 'slot', state.slot);

        const only = look.translationOnly && view.kind === 'translation';
        const media = only && hasMedia(passage);
        if (state.stale || state.media !== media || !sameView(state.shown, view)) {
          element.replaceChildren(renderView(passage, view, media));
          state.shown = { ...view };
          state.media = media;
          state.stale = false;
        }

        conceal(state, only, measured);
        setAttribute(element, ALONE, state.hidden.some((node) => node.nodeType === 3) ? '' : null);
        const { metrics } = state;
        const sizing = metrics
          ? `font-size:${(metrics.fontSize * look.fontScale) / 100}px!important;line-height:${metrics.lineHeight}!important`
          : '';
        if (sizing !== state.sizing) {
          element.style.cssText = sizing;
          dropEmptyStyle(element);
          state.sizing = sizing;
        }
        place(element, passage);
      }
    },

    outputOf: (element) => outputs.get(element),

    readText: (node) => node.data || originals.get(node) || '',

    pageEdited: (node) => void originals.delete(node),

    releaseCopy(element) {
      // Only what carries our marks: the tag's name alone could be anyone's.
      if (outputs.has(element) || element.getAttribute('translate') !== 'no' || !element.hasAttribute('data-pt-style')) return;
      if (element.hasAttribute(ALONE)) return;
      const parent = element.parentElement;
      element.remove();
      if (!parent) return;
      for (const hidden of [parent, ...parent.children]) {
        if (!hidden.hasAttribute(HIDE_ATTRIBUTE) || hiding.has(hidden)) continue;
        hidden.removeAttribute(HIDE_ATTRIBUTE);
        const { style } = hidden as Styled;
        if (!style.getPropertyValue('--pt-margin') && !style.getPropertyValue('--pt-padding')) continue;
        style.removeProperty('--pt-margin');
        style.removeProperty('--pt-padding');
        dropEmptyStyle(hidden);
      }
    },
  };
}
