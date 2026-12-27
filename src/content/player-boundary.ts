import { TRANSLATION_TAG } from './model';
import { OVERLAY_TAG } from './overlay';

export interface PlayerBoundary {
  /** Called with newly found player boxes. Returns an unsubscribe. */
  onFound(listener: (boxes: Element[]) => void): () => void;
  /** Looks at every video under root (root may be one): also those seen before, as size and place may have
      changed. Returns boxes that are new. */
  inspect(root: ParentNode): Element[];
  /** Right before writing: takes in only videos that appeared in the document since last looked; skips those
      without layout (inspect decides on them later). Next to free when there are none. */
  inspectNew(): void;
  isPlayer(element: Element): boolean;
  /** Inside a player as rendered: looking up through assigned slots and shadow roots. */
  isInside(node: Node): boolean;
  /** `isInside` with memoised ancestry, valid for one synchronous batch. */
  batch(): (node: Node) => boolean;
}

const KNOWN =
  ':is([data-testid="videoPlayer"], [data-testid="videoComponent"], .html5-video-player, #movie_player, .video-js, ' +
  '.jwplayer, .plyr, .dplayer, .xgplayer, .bpx-player-container, .vjs-control-bar, media-controller):not(html, body)';
const PROSE = new Set(['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'dl', 'blockquote', 'pre', 'table']);
/** What says by its markup that it is text. Plain boxes of words next to a video stay the player's: controls are made of them. */
const CAPTION = new Set([...PROSE, 'figcaption']);
const CONTROLS = 'button, input, select, textarea, progress, meter, svg, canvas, video, [role], [tabindex], [onclick]';
// A timestamp or elapsed/total readout is a player cue. An event at
// "8:00 tonight" in the middle of a sentence is not a control.
const PLAYER_TIME = /^(?:\d+:)?\d{1,2}:\d\d$|\d:\d\d\s*\/\s*(?:\d+:)?\d{1,2}:\d\d|(?:^|\s)(?:\d+:)?00:\d\d[.!。]?$|(?:^|\s)\d{1,2}:\d\d:\d\d(?:\s|$)/u;
const SPACED_SENTENCE = /^(?=.{24})\S+(?:\s+\S+){3}/su;
const UNSPACED_SENTENCE = /[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Hangul}\p{sc=Thai}]{10}/u;
const UNREAD = new Set([TRANSLATION_TAG, OVERLAY_TAG, 'script', 'style']);

/** A video smaller than this either way has no layout worth measuring. */
const MIN_SIZE = 40;
/** How much larger than the video a wrapper may be and still be the same box: borders, a control bar below. */
const EXTRA_WIDTH = 8;
const EXTRA_HEIGHT = 80;
const MAX_TEXT = 1000;

/** The parent element, or the host when node is a shadow root or sits directly in one. */
export function parentAcross(node: Node): Element | null {
  const parent = node.parentNode ?? node;
  if (parent.nodeType === Node.ELEMENT_NODE) return parent === node ? null : (parent as Element);
  return parent.nodeType === Node.DOCUMENT_FRAGMENT_NODE ? ((parent as ShadowRoot).host ?? null) : null;
}

/** Where node is rendered: the slot it is assigned to, otherwise its parent. */
export function renderedIn(node: Node): Element | null {
  return (node as Partial<Element>).assignedSlot ?? parentAcross(node);
}

/** Whether node is ancestor or within it, shadow trees included. */
export function composedContains(ancestor: Element, node: Node): boolean {
  for (let at: Node | null = node; at; at = parentAcross(at.getRootNode())) {
    if (ancestor.contains(at)) return true;
  }
  return false;
}

function isPage(element: Element): boolean {
  return element === document.body || element === document.documentElement;
}

function holdsProse(element: Element): boolean {
  for (let child = element.firstElementChild; child; child = child.nextElementSibling) {
    if (PROSE.has(child.localName)) return true;
  }
  return false;
}

function hasBriefText(element: Element): boolean {
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, (node) => {
    if (node.nodeType === Node.TEXT_NODE) return NodeFilter.FILTER_ACCEPT;
    return UNREAD.has((node as Element).localName) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_SKIP;
  });
  let length = 0;
  while (walker.nextNode()) {
    length += (walker.currentNode as Text).data.trim().length;
    if (length > MAX_TEXT) return false;
  }
  return true;
}

/**
 * Whether wrapper also holds a sentence of the page above or below the video: in the flow, over no part of the
 * picture and with nothing to operate. What lies over the picture, or looks like a control, is the player's.
 */
function holdsCaption(wrapper: Element, video: Element, size: DOMRect): boolean {
  for (let child = wrapper.firstElementChild; child; child = child.nextElementSibling) {
    // A separate text block in a semantic post can also be its caption.
    // Keep generic player shells, overlays and interactive descendants out.
    const post = wrapper.matches('article,[role="article" i]') && video.parentElement !== wrapper &&
      child.matches('div,span') && !child.querySelector('[contenteditable], [aria-controls], a[href="#"]');
    if ((!CAPTION.has(child.localName) && !post) || child.matches(CONTROLS) || composedContains(child, video)) continue;
    const words = (child.textContent ?? '').trim();
    if (PLAYER_TIME.test(words) || !(SPACED_SENTENCE.test(words) || UNSPACED_SENTENCE.test(words))) continue;
    if (post && child.querySelector('a')) {
      const prose = document.createTreeWalker(child, NodeFilter.SHOW_TEXT, node =>
        !node.parentElement?.closest('a,script,style,[hidden],[aria-hidden="true"]') &&
        /\p{L}/u.test((node as Text).data) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP);
      if (!prose.nextNode()) continue;
    }
    if (child.querySelector(CONTROLS)) continue;
    const rect = child.getBoundingClientRect();
    if (rect.height === 0 || (rect.top < size.bottom - 1 && rect.bottom > size.top + 1)) continue;
    const style = getComputedStyle(child);
    if ((style.position === 'static' || style.position === 'relative') &&
        (style.cursor !== 'pointer' || (post && getComputedStyle(wrapper).cursor === 'pointer'))) return true;
  }
  return false;
}

/** A narrow player can occupy a much wider two-part post. A lone
 * control or overlay directly touching the video belongs to the player.
 * Do not infer anything from an article merely containing a link. */
function playerInPost(parent: Element, size: DOMRect): Element | null {
  const article = parent.parentElement;
  if (!article?.matches('article,[role="article" i]') || article.childElementCount !== 2 || holdsProse(parent)) return null;
  const adjacent = parent.previousElementSibling ?? parent.nextElementSibling;
  if (!adjacent?.matches('div,span') || adjacent.querySelector('p,article')) return null;
  const rect = adjacent.getBoundingClientRect();
  if (!rect.height || rect.top > size.bottom + 8 || rect.bottom < size.top - 8 || rect.right <= size.left || rect.left >= size.right) return null;
  const style = getComputedStyle(adjacent);
  if (style.position === 'absolute' && rect.bottom > size.top && rect.top < size.bottom) return article;
  if (rect.height > EXTRA_HEIGHT) return null;
  const words = (adjacent.textContent ?? '').trim();
  const action = adjacent.querySelector(':scope > a[href="#"]:only-child, :scope > [aria-controls]:only-child');
  const clickable = style.cursor === 'pointer' && getComputedStyle(article).cursor !== 'pointer';
  return clickable || PLAYER_TIME.test(words) || (action && action.textContent?.trim() === words) ? article : null;
}

/**
 * The box of one video. `overlayHolders` remembers which wrappers may hold the overlays of a video without layout;
 * without it such a video is left undecided (null).
 */
function boxOf(video: Element, overlayHolders?: Map<Element, boolean>): Element | null {
  const size = video.getBoundingClientRect();
  const parent = parentAcross(video);
  if (size.width >= MIN_SIZE && size.height >= MIN_SIZE) {
    let box = video;
    for (let outer = parent; outer && !isPage(outer); outer = parentAcross(outer)) {
      const rect = outer.getBoundingClientRect();
      if (rect.width > size.width + EXTRA_WIDTH || rect.height > size.height + EXTRA_HEIGHT) break;
      if (holdsCaption(outer, video, size)) break;
      box = outer;
    }
    // A larger parent is a panel of the video's, unless it is the text the video sits in or has under it.
    const own = box === video && parent && !isPage(parent) && !holdsProse(parent) && !holdsCaption(parent, video, size);
    if (parent && (own || box === parent)) return playerInPost(parent, size) ?? parent;
    return box;
  }
  if (!overlayHolders) return null;
  for (const holder of [parent && parentAcross(parent), parent]) {
    if (!holder) continue;
    let holds = overlayHolders.get(holder);
    if (holds === undefined) {
      holds = !isPage(holder) && !holdsProse(holder) && hasBriefText(holder);
      overlayHolders.set(holder, holds);
    }
    // Before the video has dimensions, test against its wrapper. The same
    // position, interaction and timestamp checks apply at both stages.
    if (holds && holder !== parent && parent && holder.matches('article,[role="article" i]') &&
        !holdsProse(parent) && holdsCaption(holder, video, parent.getBoundingClientRect())) return parent;
    if (holds) return holder;
  }
  return video;
}

export function createPlayerBoundary(): PlayerBoundary {
  const players = new WeakMap<Element, Set<Element>>();
  const owners = new WeakMap<Element, Element>();
  const looked = new WeakSet<Element>();
  const listeners = new Set<(boxes: Element[]) => void>();
  const videos = document.getElementsByTagName('video');

  function isPlayer(element: Element): boolean {
    // Feed frameworks reuse an existing box for a later text-only post.
    // Never keep that box blocked just because it once held a video.
    const group = players.get(element);
    if (group) {
      for (const video of group) {
        if (!composedContains(element, video)) group.delete(video);
      }
      if (group.size) return true;
      players.delete(element);
    }
    return element.matches(KNOWN);
  }

  /** Only after every box is worked out: a listener may write. */
  function announce(found: Element[]): void {
    if (found.length > 0) for (const listener of listeners) listener(found);
  }

  function take(video: Element, box: Element | null, found: Element[]): void {
    if (!box) return;
    const old = owners.get(video);
    if (old && old !== box) players.get(old)?.delete(video);
    owners.set(video, box);
    let group = players.get(box);
    if (!group?.size) {
      players.set(box, (group = new Set()));
      found.push(box);
    }
    group.add(video);
  }

  return {
    onFound(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    inspect(root) {
      const found: Element[] = [];
      const overlayHolders = new Map<Element, boolean>();
      const visit = (video: Element): void => {
        looked.add(video);
        take(video, boxOf(video, overlayHolders), found);
      };
      if ((root as Partial<Element>).localName === 'video') visit(root as Element);
      // Known player markup needs no search: isPlayer matches it.
      for (const video of root === document ? videos : root.querySelectorAll('video')) visit(video);
      announce(found);
      return found;
    },

    inspectNew() {
      if (videos.length === 0) return;
      const found: Element[] = [];
      for (const video of videos) {
        if (looked.has(video)) continue;
        looked.add(video);
        take(video, boxOf(video), found);
      }
      announce(found);
    },

    isPlayer,

    isInside(node) {
      for (let at: Node | null = node; at; at = renderedIn(at)) {
        if (at.nodeType === Node.ELEMENT_NODE && isPlayer(at as Element)) return true;
      }
      return false;
    },

    batch() {
      const memo = new Map<Node, boolean>();
      return (node) => {
        const path: Node[] = [];
        let inside = false;
        for (let at: Node | null = node; at; at = renderedIn(at)) {
          const known = memo.get(at);
          if (known !== undefined) {
            inside = known;
            break;
          }
          path.push(at);
          if (at.nodeType === Node.ELEMENT_NODE && isPlayer(at as Element)) {
            inside = true;
            break;
          }
        }
        for (const at of path) memo.set(at, inside);
        return inside;
      };
    },
  };
}
