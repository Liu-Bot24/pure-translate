import { isControlLabel, isReaderLabel, isTranslatableText } from '../lib/text-filter';
import { TRANSLATION_TAG, isShortLabel, type Host, type Part, type Passage, type SourceText } from './model';
import { componentRoot, OVERLAY_TAG } from './overlay';
import { concealedByStyle, concealedText, CONTROL_SELECTOR, masked, SCREEN_READER_ONLY, textWidget, visible } from './source-policy';
import { parentAcross, renderedIn } from './player-boundary';

export interface SegmenterPolicy {
  /** Subtree never touched: players, site exclusions. */
  excluded(element: Element): boolean;
  /** Skip navigation, header and footer elements that are outside main content (main, article, role=main). */
  contentOnly(): boolean;
  minLength(): number;
  /** Use instead of node.data: translation-only display may have emptied the node. */
  readText(node: Text): string;
  ownsTranslation?(element: Element): boolean;
  /** A display:none element was skipped and may be shown later. */
  hidden(element: Element): void;
  /** An element was skipped for its visibility and may be seen later. */
  invisible(element: Element, waitForText?: boolean): void;
  shadow(root: ShadowRoot): void;
  pendingComponent?(host: Element, inline: boolean): void;
  /** Keep a newly revealed wrapper's translation inside its visibility boundary. */
  revealedWrapper?(host: Element): boolean;
}

export interface Segmenter {
  /** Start of a synchronous pass: anything cached from the DOM or styles is stale. */
  beginPass(): void;
  /** This element starts paragraphs of its own (as opposed to flowing within its parent's text). */
  startsPassages(element: Element): boolean;
  /** An inline wrapper can start or stop dividing its parent when its children change. */
  flowsWithin(element: Element): boolean;
  /** Re-evaluate a header whose two prose blocks may have arrived separately. */
  introduction(header: Element): Element[];
  /** Nearest element at or above node that starts passages; null when something left alone or ignored is met first;
      the shadow root when none is met inside a shadow tree. */
  hostOf(node: Node): Host | null;
  /** Whether an automatic scan may start here: the host and every ancestor, across shadow roots, allow it. */
  canScan(host: Host, explicit?: boolean, ownText?: Text): boolean;
  /** The host's own passages. With descend, also the hosts to read next: its open shadow root (after
      policy.shadow(root)) first, then nested hosts in document order. */
  read(host: Host, descend: boolean, copied?: ReadonlySet<Element>): { passages: Passage[]; children: Host[] };
  /** Whether every previously copied node is still eligible for local display. */
  copiesVisible(passage: Passage): boolean;
  /** An element whose box shows where the passage is, for viewport observation. */
  anchorOf(passage: Passage): Element | null;
}

const MAX_PARTS = 24;
const ICON_HEIGHT = 32;
/** A longer alt describes a picture; an emoji with joiners stays below this. */
const EMOJI_ALT_LENGTH = 12;

// What an element is to the text around it.
const SKIP = 0; // contributes nothing, divides nothing
const WALL = 1; // divides the text and is never walked into
const BLOCK = 2; // divides the text and has passages of its own
const INLINE = 3; // flows within the text
const BREAK = 4;
const ATOM = 5; // within the sentence and repeated in the translation, without words: a formula
const WORDS = 6; // within the sentence, with its words kept as they are
const IMAGE = 7;
const VOID = 8; // within the sentence, adding nothing: whitespace comes only from the text around it

interface Info {
  kind: number;
  /** Computed display; for the kinds that need no style, just whether there is a box. */
  display: string;
  style: CSSStyleDeclaration | null;
  /** An inline element that starts passages: it holds something that divides, or a shadow root. */
  own?: boolean;
  control?: boolean;
  glyphRow?: boolean;
  joinedRuns?: boolean;
  keepsNewlines?: boolean;
  /** Weight, slant and colour of the text. */
  look?: string;
  scannable?: boolean;
}

const fixed = (kind: number, display: string): Info => ({ kind, display, style: null });
const SKIPPED = fixed(SKIP, '');
/** Skipped, yet sitting within a sentence: its paragraph is the one around it. */
const ASIDE = fixed(SKIP, '');
const WALLED = fixed(WALL, 'block');
const SKIPPED_FRAME = fixed(WALL, 'block');
const LINE_BREAK = fixed(BREAK, '');
const AN_ATOM = fixed(ATOM, 'inline');
const SOME_WORDS = fixed(WORDS, 'inline');
const AN_IMAGE = fixed(IMAGE, 'inline');
// visibility can be overridden by a descendant. aria-hidden applies to the entire subtree.
const UNSEEN = fixed(SKIP, '');
const A_VOID = fixed(VOID, 'inline');
const HIDDEN_VOID = fixed(VOID, 'inline');
const HIDDEN_WALL = fixed(WALL, 'block');

// Local names: lowercase in the HTML, SVG and MathML namespaces alike.
const UNRENDERED = new Set([
  ...[TRANSLATION_TAG, OVERLAY_TAG, 'script', 'style', 'noscript', 'template', 'head', 'title', 'meta', 'link', 'base'],
  ...['param', 'source', 'track', 'area'],
]);
const ANNOTATION = new Set(['rt', 'rp', 'wbr']);
const LEFT_ALONE = new Set([
  ...['option', 'optgroup', 'meter', 'progress'],
  ...['video', 'audio', 'canvas', 'svg', 'map', 'iframe', 'frame', 'embed', 'object', 'hr'],
]);
const FORMULA_TAGS = new Set(['math', 'mjx-container']);
const OURS = new Set([TRANSLATION_TAG, OVERLAY_TAG]);
const CODE = new Set(['pre', 'code', 'kbd', 'samp', 'var', 'tt']);
const PHRASE = new Set([
  ...['b', 'strong', 'i', 'em', 'u', 's', 'strike', 'del', 'ins', 'mark', 'small', 'big', 'sub', 'sup', 'cite', 'q'],
  ...['dfn', 'abbr'],
]);
const SITE_FRAME = new Set(['nav', 'header', 'footer']);
const MAIN_CONTENT = 'main, article, [role="main"]';
const HERO_NAME = /(?:^|[\s_-])(?:hero|jumbotron)(?:$|[\s_-])/i;
const INTRO_TITLE = 'h1,[role="heading" i][aria-level="1"]';
const ARTICLE_TITLE = INTRO_TITLE + ',h2,[role="heading" i][aria-level="2"]';
const ARTICLE_ROLE = '[role="article" i]';
const INTRO_CONTROL = CONTROL_SELECTOR + ',a,form,nav,dialog,footer,aside';
const INTRO_BOUNDARY = INTRO_CONTROL + ',[role]';
const SUBTITLE = /(?:^|[\s_-])(?:lead|lede|subtitle|subheading|tagline)(?:$|[\s_-])/i;

export function introChanged(element: Element, name: 'class' | 'id', before: string, after: string) {
  return (HERO_NAME.test(before) !== HERO_NAME.test(after) ||
    (name === 'class' && element.localName === 'div' && SUBTITLE.test(before) !== SUBTITLE.test(after))) &&
    !!element.closest('header');
}

function introText(el: Element) {
  return el.localName === 'p' || (el.localName === 'div' && SUBTITLE.test(el.getAttribute('class') ?? '') &&
    !el.querySelector('div,p,section,ul,ol,table,article,h1,h2,h3,h4,h5,h6'));
}
const CONTROL_ROLES = new Set([
  'button', 'option', 'tab', 'radio', 'checkbox', 'switch', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'treeitem',
]);

function isControl(element: Element): boolean {
  const tag = element.localName;
  return (
    tag === 'button' || tag === 'summary' ||
    (tag === 'label' && (element.hasAttribute('for') || !!element.querySelector('input,select,textarea'))) ||
    CONTROL_ROLES.has(element.getAttribute('role')?.trim().toLowerCase() ?? '')
  );
}

const classed = (names: string): RegExp => new RegExp(`(?:^|\\s)(?:${names})(?:\\s|$)`);
const NO_TRANSLATE = classed('notranslate');
const FORMULA = classed('katex|MathJax');
/** Icon fonts spell the icon as ligature text: one name, or nothing but a pseudo-element. */
const ICON_NAME = /^\s*[\w-]{0,40}\s*$/;
const ICON_FONT = /Material (?:Icons|Symbols)|Google (?:Symbols|Material Icons)|Font ?Awesome/i;
/** Punctuation that stays attached to the word before it. */
const CLOSING = /^[,.;:!?)\]}%\u3001\u3002\uff0c\uff1b\uff1a\uff01\uff1f\uff09\u300d\u300f\u201d\u2019]/;

const COLLAPSIBLE = /[ \t\n\r\f]/;
const COLLAPSIBLE_RUN = /[ \t\n\r\f]+/g;
const KEEPS_NEWLINES = /^(?:preserve|preserve-breaks|break-spaces)$/;
const TRANSPARENT = /^transparent$|^rgba\(.*, 0\)$|\/ 0\)$/;
/** Computed displays that put an element inside its parent's lines. */
const INLINE_LEVEL = /^(?:inline|contents|ruby|math)/;
const FLEX_OR_GRID = /(?:flex|grid)$/;
/** Inline-level displays that make a box of their own, the only ones a transform applies to. */
const INLINE_BOX = /^inline-/;
const LETTER = /\p{L}/u;
const SEPARATORS = ['', ' ', '\n', '\n\n'] as const;
const SPACE = 1;
const NEWLINE = 2;

/** A placeholder of the passage being read, and where its tags go in the payload. */
interface Slot {
  part: Part;
  /** Index in the payload pieces; -1 once a group turned out to have no words. */
  open: number;
  close: number;
  /** Payload content before and up to its end, to tell whether it wraps everything. */
  from: number;
  to: number;
}

export function createSegmenter(policy: SegmenterPolicy): Segmenter {
  let infos = new Map<Element, Info>();
  const intros = new Map<Element, Element[]>();

  // Some landing pages put their main heading and introduction in a header
  // alongside the navigation. Only descend into the two prose blocks.
  function headerIntro(header: Element): Element[] {
    if (header.localName !== 'header') return [];
    const cached = intros.get(header);
    if (cached) return cached;
    const result: Element[] = [];
    intros.set(header, result);
    // A feed's ARIA article can supply the same heading structure without
    // opting its toolbar, author controls or nested navigation into the scan.
    if (header.closest(MAIN_CONTENT) || header.closest(INTRO_CONTROL) ||
        header.matches('[role]:not([role="banner" i])')) return result;
    const article = header.parentElement?.closest('[role]');
    if (article && !article.matches(ARTICLE_ROLE)) return result;
    // Only permit document containers outside an explicitly marked article.
    // A toolbar, navigation menu or dialog anywhere on the path still wins.
    if (article?.parentElement?.closest('[role]:not([role="article" i],[role="feed" i],[role="region" i])')) return result;
    const headings = header.querySelectorAll(article ? ARTICLE_TITLE : INTRO_TITLE);
    const title = headings[0];
    const intro = title?.nextElementSibling;
    if (headings.length !== 1 || !title || !intro || !introText(intro)) return result;
    // Require an explicit group, not just a site name and an account line.
    let grouped = !!article || title.parentElement?.localName === 'hgroup';
    for (let at = title.parentElement; at; at = at.parentElement) {
      if (HERO_NAME.test(at.id) || HERO_NAME.test(at.getAttribute('class') ?? '')) grouped = true;
      if (at === header) break;
    }
    if (!grouped || title.closest('header') !== header) return result;
    for (const block of [title, intro]) {
      if (block.querySelector(INTRO_BOUNDARY)) return result;
      for (let at: Element | null = block; at && at !== header; at = at.parentElement) {
        const info = classify(at);
        const heading = at === title && at.matches('[role="heading" i]');
        if ((info.kind !== BLOCK && info.kind !== INLINE) || at.matches(heading ? INTRO_CONTROL : INTRO_BOUNDARY)) return result;
      }
    }
    result.push(title, intro);
    return result;
  }

  // A header exception must not be cached on the shared ancestors of the
  // heading and its siblings. Recheck every boundary except that one header.
  function inHeaderIntro(host: Host): boolean {
    if (!(host instanceof Element)) return false;
    const header = host.closest('header');
    if (!header || classify(header) !== SKIPPED_FRAME || !headerIntro(header).some(block => block.contains(host))) return false;
    for (let at = parentAcross(host); at; at = parentAcross(at)) {
      if (at === header) continue;
      const info = classify(at);
      if (info.kind !== BLOCK && info.kind !== INLINE) return false;
    }
    return true;
  }

  function classify(element: Element): Info {
    let info = infos.get(element);
    if (!info) infos.set(element, (info = inspect(element)));
    return info;
  }

  function inspect(element: Element): Info {
    const tag = element.localName;
    if (tag === 'br') return LINE_BREAK; // also when CSS hides it
    if (UNRENDERED.has(tag)) return SKIPPED;
    const parent = element.parentElement;
    if (parent?.localName === 'details' && !parent.hasAttribute('open') &&
        (tag !== 'summary' || parent.querySelector(':scope > summary') !== element)) return SKIPPED;
    // A slot with assigned nodes does not render its own children.
    if (ANNOTATION.has(tag)) return ASIDE;
    if (tag === 'slot' && (element as HTMLSlotElement).assignedNodes().length > 0) {
      // The fallback is not rendered, but the slot can reveal its existing
      // assignment without changing which elements are assigned to it.
      const style = getComputedStyle(element);
      if (style.display === 'none' || style.visibility !== 'visible' || concealedByStyle(style)) {
        policy.invisible(element);
      }
      return ASIDE;
    }
    // Next to a shadow tree only what is slotted renders, yet the rest still has a computed style.
    if (element.parentElement?.shadowRoot && !element.assignedSlot) return SKIPPED;

    const alone = LEFT_ALONE.has(tag);
    let formula = FORMULA_TAGS.has(tag);
    let verbatim = CODE.has(tag);
    let concealed = false;
    if (element.hasAttributes()) {
      const classes = element.getAttribute('class') ?? '';
      if (SCREEN_READER_ONLY.test(classes)) return ASIDE;
      formula ||= FORMULA.test(classes);
      concealed = element.getAttribute('aria-hidden')?.toLowerCase() === 'true';
      verbatim ||=
        tag !== 'html' && tag !== 'body' && (element.getAttribute('translate')?.toLowerCase() === 'no' || NO_TRANSLATE.test(classes));
    }
    // The effective value: inherited, switched off by contenteditable=false, on everywhere under designMode.
    if (policy.excluded(element) || (element as HTMLElement).isContentEditable ||
        element.hasAttribute('inert') || textWidget(element)) return WALLED;

    const style = getComputedStyle(element);
    const display = style.display;
    if (display === 'none') policy.hidden(element);
    // No display at all: not in a document.
    if (display === 'none' || display === '' || element.hasAttribute('hidden') || masked(style)) return SKIPPED;
    if (concealedByStyle(style)) {
      policy.invisible(element);
      return SKIPPED;
    }
    if (SITE_FRAME.has(tag) && policy.contentOnly() && !element.closest(MAIN_CONTENT)) {
      return concealed || verbatim || style.visibility !== 'visible' ? WALLED : SKIPPED_FRAME;
    }
    if (style.visibility !== 'visible') {
      policy.invisible(element);
      return UNSEEN;
    }
    const inline = INLINE_LEVEL.test(display);
    // A control between two runs of text must stay between them, even inside an inline wrapper.
    if (tag === 'input' || tag === 'select' || tag === 'textarea') return WALLED;
    if (alone) return inline ? A_VOID : WALLED;
    if (concealed) return inline ? HIDDEN_VOID : HIDDEN_WALL;
    if (formula) return inline ? AN_ATOM : WALLED;
    if (verbatim) return inline && !isControl(element) ? SOME_WORDS : WALLED;
    if (tag === 'img') return inline ? AN_IMAGE : WALLED;
    if (isIcon(element, style)) return inline ? A_VOID : WALLED;
    // A logical paragraph boundary only. Leave the control's display and hit area to the page.
    if (isControl(element)) return { kind: BLOCK, display, style, control: true };
    const emptyMount = tag === 'div' ? !element.firstChild : tag.includes('-') && !element.firstElementChild &&
      (!element.firstChild || (element.firstChild === element.lastChild && !element.firstChild.textContent?.trim()));
    const placeholder = tag.includes('-') && element.childElementCount === 1 && !element.matches(':defined');
    if ((emptyMount || placeholder) && !element.shadowRoot && element instanceof HTMLElement && !element.matches(CONTROL_SELECTOR)) {
      policy.pendingComponent?.(element, display === 'inline' || display === 'contents');
    }
    // A translation placed beside a box that is turned over or around would not be turned with it, so the box
    // gets its own passage and the translation goes inside. Google turns a result's title over twice this way.
    const turned = inline && INLINE_BOX.test(display) && turns(style);
    return { kind: inline && !turned ? INLINE : BLOCK, display, style };
  }

  /** Whether a transform shows the box mirrored or rotated, rather than only moved or resized. */
  function turns(style: CSSStyleDeclaration): boolean {
    if ((style.rotate && style.rotate !== 'none') || (style.scale && style.scale.includes('-'))) return true;
    const transform = style.transform;
    if (!transform || transform === 'none') return false;
    try {
      const { a, b, c, d } = new DOMMatrixReadOnly(transform);
      return a < 0 || d < 0 || Math.abs(b) > 1e-6 || Math.abs(c) > 1e-6;
    } catch {
      return false;
    }
  }

  /** The font is looked at only where the content could be an icon's. */
  function isIcon(element: Element, style: CSSStyleDeclaration): boolean {
    const only = element.firstChild;
    if (only && (only !== element.lastChild || only.nodeType !== Node.TEXT_NODE || !ICON_NAME.test((only as Text).data))) {
      return false;
    }
    return ICON_FONT.test(style.fontFamily);
  }

  // A projected text node inherits from the slot, not its light-DOM parent.
  // The slot itself is deliberately skipped by classify() while occupied.
  // A frame skipped by the article finder may have no cached style.
  // Its own text must also be checked when selected explicitly.
  function invisibleText(node: Text, parent: Info): boolean {
    const owner = node.assignedSlot ?? parentAcross(node);
    if (!owner) return false;
    return concealedText(owner, !node.assignedSlot && parent.style ? parent.style : getComputedStyle(owner));
  }

  // Re-evaluate the site's text even while our previous bilingual result
  // is still attached. An arbitrary second child is never ignored.
  function onlySource(child: Element): Text | null {
    const text = child.firstChild;
    if (!(text instanceof Text)) return null;
    const sibling = text.nextSibling;
    return !sibling || (!sibling.nextSibling && sibling instanceof Element &&
      sibling.localName === TRANSLATION_TAG && policy.ownsTranslation?.(sibling)) ? text : null;
  }

  /** Zero-font rows also contain independent labels. Join only a verified
   * letter heading, or a simple run of prose with evidence of a word boundary. */
  function joinedRuns(host: Element): boolean {
    if (!host.matches('p,h1,h2,h3,h4,h5,h6,figcaption,blockquote,[role="heading" i]') ||
        host.shadowRoot || host.matches(CONTROL_SELECTOR)) return false;
    if (splitLetters(host)) return true;
    let links = 0;
    let words = 0;
    let spaced = false;
    let preceding = '';
    for (const child of host.childNodes) {
      if (child instanceof Text && !policy.readText(child).trim()) continue;
      if (!(child instanceof HTMLElement)) return false;
      if (child.localName === TRANSLATION_TAG) continue;
      if (child.localName === 'a' && ++links > 1) return false;
      const source = onlySource(child);
      if (!source || classify(child).kind !== INLINE || child.matches('[role],[onclick],[tabindex]')) return false;
      const value = policy.readText(source);
      if (words && (/\s$/.test(preceding) || /^\s/.test(value))) spaced = true;
      preceding = value;
      words++;
    }
    return words > 1 && (spaced || (links === 1 && words >= 3));
  }

  function startsOwn(element: Element, info: Info): boolean {
    if (info.own === undefined) {
      // Inline words of a sentence and the letters of a title still belong
      // together when the page sets their parent's font to zero to remove gaps.
      const parent = parentAcross(element);
      let own = element.shadowRoot !== null || (info.display === 'contents' && !!policy.revealedWrapper?.(element));
      if (!own && parent && info.style?.fontSize !== '0px') {
        const outer = classify(parent);
        const style = element.assignedSlot ? getComputedStyle(element.assignedSlot) : outer.style ?? getComputedStyle(parent);
        if (style.fontSize === '0px') own = !outer.style || !(outer.joinedRuns ??= joinedRuns(parent));
        // A visible child inside a transparent wrapper has its own paint
        // context. A translation next to that child would inherit the mask.
        else if (info.style && concealedText(element.assignedSlot ?? parent, style) &&
                 !concealedText(element, info.style)) own = !(outer.joinedRuns ??= splitLetters(parent));
      }
      for (let child = element.firstElementChild; child && !own; child = child.nextElementSibling) {
        own = divides(child, classify(child));
      }
      info.own = own;
    }
    return info.own;
  }

  function divides(element: Element, info: Info): boolean {
    return info.kind === BLOCK || info.kind === WALL || (info.kind === INLINE && startsOwn(element, info));
  }

  // The passage being read. Text and payload get the same words but keep their own pending whitespace: a
  // placeholder without words is something to put a space before in the payload only.
  let text = '';
  let pieces: string[] = [];
  let slots: Slot[] = [];
  let sources: SourceText[] = [];
  let live = 0;
  let missingPlaceholder = false;
  /** Counts what went into the payload: words and atoms. */
  let content = 0;
  let textGap = 0;
  let payloadGap = 0;
  /** The payload ends with a space written ahead of a group. */
  let spaced = false;
  /** An inline-block has begun, or one with words has ended: its words stand apart from what is next to it. */
  let beforeBox = false;
  let afterBox = false;
  let first: Node | null = null;
  let last: Node | null = null;
  // An icon and its wrapper stay on the page. In particular do not shrink their host,
  // or put a translation after a trailing icon just because it contributes no words.
  let decoration = false;

  function reset(): void {
    text = '';
    pieces = [];
    slots = [];
    sources = [];
    live = content = textGap = payloadGap = 0;
    missingPlaceholder = false;
    spaced = beforeBox = afterBox = false;
    first = last = null;
    decoration = false;
  }

  const wider = (gap: number, by: number): number => (by === SPACE ? gap || SPACE : gap >= NEWLINE ? 3 : NEWLINE);

  function gap(by: number): void {
    textGap = wider(textGap, by);
    if (by !== SPACE || !spaced) payloadGap = wider(payloadGap, by);
  }

  /** Whitespace shows only between content, which also trims every line. */
  function settlePayload(): void {
    if (content > 0 && payloadGap > 0) {
      pieces.push(SEPARATORS[payloadGap] ?? '');
      spaced = true;
    }
    payloadGap = 0;
  }

  function read(words: string): void {
    if (text !== '') text += SEPARATORS[textGap] ?? '';
    textGap = 0;
    text += words;
  }

  function write(words: string): void {
    settlePayload();
    pieces.push(words);
    content++;
    spaced = false;
  }

  function standApart(words: string): void {
    if (beforeBox || (afterBox && !CLOSING.test(words))) gap(SPACE);
    beforeBox = afterBox = false;
  }

  function addText(node: Text, parent: Info): void {
    const data = policy.readText(node);
    if (data === '') return;
    if (invisibleText(node, parent)) {
      const owner = node.assignedSlot ?? parentAcross(node);
      if (owner && data.trim()) policy.invisible(owner, true);
      return;
    }
    if (data.trim()) {
      const link = node.parentElement?.closest('a') ?? null;
      sources.push({ node, parent: node.parentNode!, value: data, link, href: link?.getAttribute('href') ?? null });
    }
    if (!data.includes('\n') || !keepsNewlines(parent)) return addCollapsed(data);
    let line = 0;
    for (const words of data.split('\n')) {
      if (line++ > 0) gap(NEWLINE);
      addCollapsed(words);
    }
  }

  function addCollapsed(data: string): void {
    if (COLLAPSIBLE.test(data)) {
      data = data.replace(COLLAPSIBLE_RUN, ' ');
      const start = data.startsWith(' ') ? 1 : 0;
      const end = data.length - (data.endsWith(' ') ? 1 : 0);
      if (start === 1) gap(SPACE);
      if (end <= start) return;
      addWords(data.slice(start, end));
      if (end < data.length) gap(SPACE);
    } else if (data !== '') {
      addWords(data);
    }
  }

  function addWords(words: string): void {
    standApart(words);
    read(words);
    write(words);
  }

  function keepsNewlines(info: Info): boolean {
    return (info.keepsNewlines ??=
      info.style !== null && KEEPS_NEWLINES.test(info.style.getPropertyValue('white-space-collapse')));
  }

  function addAtom(element: Element, words: string, media: boolean, copyNodes?: ReadonlySet<Node>,
                   copyRoots?: ReadonlySet<ShadowRoot>, formula = false): void {
    if (live >= MAX_PARTS) {
      // Never fall back to unescaped, verbatim page content. An omitted
      // code/opt-out token would also change the meaning of the sentence.
      missingPlaceholder = true;
      return;
    }
    if (words !== '') standApart(words);
    settlePayload();
    slots.push({ part: { element, atom: true, media, formula, words, copyNodes, copyRoots }, open: pieces.push('') - 1, close: -1, from: content, to: 0 });
    live++;
    content++;
    spaced = false;
    if (words !== '') read(words);
  }

  function addImage(image: HTMLImageElement): void {
    const alt = image.alt;
    if (alt.length <= EMOJI_ALT_LENGTH && alt.trim() !== '' && !LETTER.test(alt)) addAtom(image, alt, false);
    else addAtom(image, '', (image.height || image.naturalHeight) > ICON_HEIGHT);
  }

  // A token is local-only, but a deep clone loses site IDs and their
  // hiding rules. Use the same visible subset for the reader and the copy.
  function localContents(element: Element, formula: boolean) {
    const copyNodes = new Set<Node>();
    let copyRoots: Set<ShadowRoot> | undefined;
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, node => {
      const parent = node.parentElement;
      // A clone loses a component's shadow tree. Never turn unprojected
      // light DOM or the hidden body of closed details into visible words.
      const root = parent instanceof HTMLElement && componentRoot(parent);
      if (root) {
        (copyRoots ??= new Set()).add(root);
        const slot = (node as Text | Element).assignedSlot;
        if (!slot) return NodeFilter.FILTER_REJECT;
        // A projected child can have visible glyphs but no visible path
        // through the slot. That path disappears on a light-DOM copy.
        for (let at: Element | null = slot; at && at !== parent; at = renderedIn(at)) {
          if (at instanceof HTMLSlotElement) {
            const scope = at.getRootNode();
            if (scope instanceof ShadowRoot) copyRoots.add(scope);
          }
          if (policy.excluded(at) || !visible(at) || SCREEN_READER_ONLY.test(at.getAttribute('class') ?? '')) {
            return NodeFilter.FILTER_REJECT;
          }
        }
      }
      if (parent?.localName === 'details' && !parent.hasAttribute('open') &&
          parent.querySelector(':scope > summary') !== node) return NodeFilter.FILTER_REJECT;
      if (node instanceof Element) {
        const info = classify(node);
        // Formula renderers often hide the visual branch from assistive
        // technology. Keep the painted structure, still checking every
        // descendant for actual CSS masks, hidden attributes and exclusions.
        const visualMath = formula && (info.kind === ATOM ||
          (info === A_VOID && node.localName === 'svg') ||
          ((info === HIDDEN_VOID || info === HIDDEN_WALL) && parent === element &&
            node.matches('.katex-html,mjx-math')));
        if (!visualMath && info.kind !== INLINE && info.kind !== BLOCK && info.kind !== WORDS &&
            info.kind !== IMAGE && info.kind !== BREAK) return NodeFilter.FILTER_REJECT;
      } else if (node instanceof Text && invisibleText(node, classify(node.parentElement!))) {
        return NodeFilter.FILTER_REJECT;
      }
      return NodeFilter.FILTER_ACCEPT;
    });
    let words = '';
    while (walker.nextNode()) {
      const node = walker.currentNode;
      copyNodes.add(node);
      if (!formula && node instanceof Text) words += policy.readText(node);
    }
    return { words: words.replace(COLLAPSIBLE_RUN, ' ').trim(), copyNodes, copyRoots };
  }

  function addVerbatim(element: Element, formula = false): void {
    const { words, copyNodes, copyRoots } = localContents(element, formula);
    addAtom(element, words, false, copyNodes, copyRoots, formula);
  }

  function look(info: Info, style: CSSStyleDeclaration): string {
    return (info.look ??= `${style.fontWeight} ${style.fontStyle} ${style.color}`);
  }

  /** Formatting a reader would miss in the translation. */
  function formats(element: Element, info: Info, parent: Info): boolean {
    const tag = element.localName;
    if (tag === 'a') return element.hasAttribute('href');
    if (PHRASE.has(tag)) return true;
    const style = info.style;
    if ((tag !== 'span' && tag !== 'font') || !style || !parent.style) return false;
    return (
      look(info, style) !== look(parent, parent.style) ||
      style.textDecorationLine !== 'none' ||
      !TRANSPARENT.test(style.backgroundColor)
    );
  }

  // Flex makes each letter a block. Use the same owning paragraph for page
  // translation, a selected range, hover and restore. Cache only for this pass.
  function letterRow(host: Element, info: Info): boolean {
    if (info.display !== 'flex' || !info.style) return false;
    const s = info.style;
    return info.glyphRow ??= s.flexDirection === 'row' &&
      (s.columnGap === 'normal' || (s.columnGap.endsWith('px') && parseFloat(s.columnGap) <= parseFloat(s.fontSize) / 8)) &&
      !s.justifyContent.startsWith('space-') && splitLetters(host, true);
  }

  /** Animated headings can wrap each glyph, including punctuation and spaces,
   * in a separate box. Preserve authored breaks, never infer a word from controls. */
  function splitLetters(host: Element, flex = false): boolean {
    if (host.childElementCount < 3) return false;
    const heading = 'h1,h2,h3,h4,h5,h6,[role="heading" i]';
    if (!host.matches(heading) && !((host.localName === 'span' || host.localName === 'a') && host.closest(heading))) return false;
    const control = host.closest(CONTROL_SELECTOR);
    if (control && control.localName !== 'a') return false;
    let count = 0;
    for (const child of host.childNodes) {
      if (child.nodeType === Node.TEXT_NODE && !policy.readText(child as Text).trim()) continue;
      if (!(child instanceof HTMLElement)) return false;
      if (child.localName === TRANSLATION_TAG || (!flex && child.localName === 'br')) continue;
      const source = onlySource(child);
      if (!source || (child.localName !== 'span' && (flex || child.localName !== 'div')) ||
          child.matches(CONTROL_SELECTOR + ',[role]')) return false;
      const glyph = policy.readText(source);
      if (/^\p{L}\p{M}*$/u.test(glyph)) count++;
      else if (!/^[\s\p{P}\p{N}\p{M}]$/u.test(glyph)) return false;
      const info = classify(child);
      const s = info.style;
      if (!s || s.fontSize === '0px' || child.shadowRoot) return false;
      if (flex ? info.kind !== BLOCK || info.display !== 'block' || s.order !== '0' || s.position !== 'static'
        : info.kind !== INLINE || !/^inline-(?:block|flex|grid)$/.test(info.display)) return false;
      if (s.marginLeft !== '0px' || s.marginRight !== '0px' || s.paddingLeft !== '0px' || s.paddingRight !== '0px') return false;
    }
    return count >= 3;
  }

  /** Reads an element that flows within the text. */
  function flow(element: Element, info: Info, parent: Info, letter: boolean, copied?: ReadonlySet<Element>): void {
    switch (info.kind) {
      case SKIP:
        // An existing local placeholder can lose all its ink. Keep its
        // position in the translated sentence without reading any hidden
        // children or requesting the same sentence without the marker.
        if (copied?.has(element)) addAtom(element, '', false, new Set());
        return;
      case VOID:
        decoration = true;
        return;
      case BREAK:
        return gap(NEWLINE);
      case ATOM:
        return addVerbatim(element, true);
      case WORDS:
        return addVerbatim(element);
      case IMAGE:
        return addImage(element as HTMLImageElement);
      case INLINE:
        break;
      default:
        return;
    }
    const box = !letter && info.display.startsWith('inline-');
    const outer = beforeBox;
    if (box) beforeBox = true;
    let group: Slot | null = null;
    if (!letter && live < MAX_PARTS && formats(element, info, parent)) {
      if (beforeBox) gap(SPACE); // ahead of the tag, not inside it
      settlePayload();
      group = { part: { element, atom: false, media: false }, open: pieces.push('') - 1, close: -1, from: content, to: 0 };
      slots.push(group);
      live++;
    }
    const before = text.length;
    const letters = !letter && element.childElementCount >= 3 && splitLetters(element);
    for (let node = element.firstChild; node; node = node.nextSibling) {
      if (node.nodeType === Node.TEXT_NODE) addText(node as Text, info);
      else if (node.nodeType === Node.ELEMENT_NODE) flow(node as Element, classify(node as Element), info, letters, copied);
    }
    if (group) {
      if (text.length > before) {
        group.close = pieces.push('') - 1;
        group.to = content;
      } else {
        group.open = -1;
        live--;
      }
    }
    if (box) {
      if (text.length > before) afterBox = true;
      else beforeBox = outer;
    }
  }

  // Recognize an ordinal by the surrounding contents list, not merely by
  // its letters. "I" is also a pronoun and MIX is an ordinary word.
  function ordinal(link: Element | null, decimal: boolean): number {
    if (!link?.matches('a[href^="#"]') || !(link.firstChild instanceof Text)) return 0;
    const marker = policy.readText(link.firstChild).trim().replace(/[.)]$/, '');
    if (decimal) return /^[1-9]\d{0,2}$/.test(marker) ? Number(marker) : 0;
    if (!marker || !/^X{0,3}(?:IX|IV|V?I{0,3})$/.test(marker)) return 0;
    const values = { I: 1, V: 5, X: 10 } as Record<string, number>;
    return [...marker].reduce((sum, ch, i) => {
      const n = values[ch]!;
      return sum + (n < (values[marker[i + 1]!] ?? 0) ? -n : n);
    }, 0);
  }

  function numberedLink(): boolean {
    if (sources.length !== 2 || slots.length) return false;
    const index = sources[0]!;
    const title = sources[1]!;
    const link = index.link;
    if (!link || link !== title.link || link.firstChild !== index.node || title.parent !== link ||
        !link.closest('nav,[role="navigation"]')) return false;
    const decimal = /^\d/.test(index.value.trim());
    const position = ordinal(link, decimal);
    if (!position || !((position > 1 && ordinal(link.previousElementSibling, decimal) === position - 1) ||
        ordinal(link.nextElementSibling, decimal) === position + 1)) return false;
    let separator = false;
    for (let n = index.node.nextSibling; n && n !== title.node; n = n.nextSibling) {
      if (n.nodeType === 8 || (n.nodeType === 3 && !n.textContent?.trim())) continue;
      if (separator || !(n instanceof HTMLElement) || n.localName !== 'span' ||
          n.getAttribute('aria-hidden') !== 'true' || n.childElementCount ||
          n.matches('[role],[tabindex],[onclick]') || !/^[·•]?$/.test(n.textContent.trim())) return false;
      separator = true;
    }
    return separator;
  }

  function finish(host: Host, sameLine: boolean, fillsHost: boolean, passages: Passage[], control: boolean): void {
    if (numberedLink()) {
      sources = sources.slice(1);
      text = sources[0]!.value.trim().replace(COLLAPSIBLE_RUN, ' ');
      fillsHost = false;
    }
    // A flex control often wraps its label in a blockified span.
    const option = () => control || (host instanceof Element && host.localName === 'span' &&
      !!host.parentElement && isControl(host.parentElement));
    if (!missingPlaceholder && sources.length && text.length >= policy.minLength()) {
      const normal = isTranslatableText(text) || (isControlLabel(text) && option());
      const separateOnly = !normal && !policy.contentOnly() && sources.length === 1 && !slots.length &&
        isReaderLabel(text) && (option() || !!sources[0]!.link?.hasAttribute('href'));
      if (!normal && !separateOnly) return reset();
      const parts = new Map<number, Part>();
      const kept = slots.filter((slot) => slot.open >= 0);
      const only = kept.length === 1 ? kept[0] : undefined;
      const envelope = only && !only.part.atom && only.from === 0 && only.to === content ? only.part.element : null;
      if (!envelope) {
        kept.forEach((slot, index) => {
          const id = index + 1;
          parts.set(id, slot.part);
          pieces[slot.open] = slot.part.atom ? `<x${id}/>` : `<g${id}>`;
          if (!slot.part.atom) pieces[slot.close] = `</g${id}>`;
        });
      }
      const nodes: Node[] = [];
      for (let node = first; node; node = node === last ? null : node.nextSibling) {
        const ours = node.nodeType === Node.ELEMENT_NODE && OURS.has((node as Element).localName);
        if (node.nodeType === Node.TEXT_NODE) nodes.push(node);
        else if (node.nodeType === Node.ELEMENT_NODE && !ours && classify(node as Element).kind !== VOID) nodes.push(node);
      }
      const label = isShortLabel(text);
      // trimEnd: a group without words may have left the space written ahead of it.
      const payload = slots.length > 0 ? pieces.join('').trimEnd() : text;
      passages.push({ host, nodes, sources, text, payload, parts, envelope, separateOnly, fillsHost: fillsHost && !decoration, sameLine: sameLine || label });
    }
    reset();
  }

  const hasBox = (element: Element): boolean => {
    const { display } = classify(element);
    return display !== '' && display !== 'contents';
  };

  return {
    beginPass() {
      infos = new Map();
      intros.clear();
    },

    startsPassages(element) {
      const info = classify(element);
      return info.kind === BLOCK || (info.kind === INLINE && startsOwn(element, info));
    },

    flowsWithin: (element) => classify(element).kind === INLINE,

    introduction: header => classify(header) === SKIPPED_FRAME ? headerIntro(header) : [],

    hostOf(node) {
      let link: Element | null = null;
      for (let at: Node | null = node; at; at = at.parentNode) {
        if (at.nodeType === Node.ELEMENT_NODE) {
          const element = at as Element;
          const info = classify(element);
          const parent = element.parentElement;
          if (info.kind === BLOCK && element.localName === 'span' && parent && parent.childElementCount >= 3 &&
              letterRow(parent, classify(parent))) return parent;
          if (info.kind === BLOCK || (info.kind === INLINE && startsOwn(element, info))) return element;
          // An explicitly requested link can stand on its own. canScan still blocks automatic
          // navigation scans, including new links added while that one is being translated.
          if (info === SKIPPED_FRAME) return link;
          if (info.kind === INLINE && element.localName === 'a' && element.hasAttribute('href')) link = element;
          // What sits within a sentence is passed through; what divides it or is not displayed has no paragraph.
          if (info.kind === WALL || info === SKIPPED) return null;
        } else if (at.nodeType === Node.DOCUMENT_FRAGMENT_NODE) {
          return (at as ShadowRoot).host ? (at as ShadowRoot) : null;
        }
      }
      return null;
    },

    canScan(host, explicit = false, ownText) {
      if (!host.isConnected) return false;
      if (ownText && invisibleText(ownText, classify(host instanceof ShadowRoot ? host.host : host))) return false;
      if (host.nodeType === Node.ELEMENT_NODE) {
        const info = classify(host as Element);
        if (info.kind !== BLOCK && info.kind !== INLINE && !(explicit && info === SKIPPED_FRAME)) return false;
      }
      const above: Info[] = [];
      let allowed = true;
      for (let at = parentAcross(host); at; at = parentAcross(at)) {
        const info = classify(at);
        if (info === UNSEEN && !at.matches('[aria-hidden="true" i],[translate="no" i],.notranslate')) continue;
        // An explicit selection can cross the main-content preference only.
        // Its result must never populate the cache used by automatic scans.
        if (explicit) {
          if (info !== SKIPPED_FRAME && info.kind !== BLOCK && info.kind !== INLINE) return false;
          continue;
        }
        if (info.kind !== BLOCK && info.kind !== INLINE) allowed = false;
        else if (info.scannable === undefined) above.push(info);
        else allowed = info.scannable;
        if (above[above.length - 1] !== info) break;
      }
      for (const info of above) info.scannable = allowed;
      return allowed || (!explicit && policy.contentOnly() && inHeaderIntro(host));
    },

    copiesVisible(passage) {
      for (const part of passage.parts.values()) {
        if (!part.copyNodes?.size) continue;
        if (!part.element.isConnected || !passage.host.contains(part.element)) return false;
        const { kind } = classify(part.element);
        if (kind !== WORDS && kind !== ATOM) return false;
        const current = localContents(part.element, kind === ATOM);
        if (part.words !== current.words) return false;
        for (const node of part.copyNodes) if (!current.copyNodes.has(node)) return false;
      }
      return true;
    },

    read(host, descend, copied) {
      const passages: Passage[] = [];
      const children: Host[] = [];
      const element = host.nodeType === Node.ELEMENT_NODE ? (host as Element) : null;
      const root = element ? element.shadowRoot : null;
      const info = classify(element ?? (host as ShadowRoot).host);
      if (info.kind !== BLOCK && info.kind !== INLINE) return { passages, children };
      const control = element !== null && !!info.control;
      const sameLine = control || (element !== null && FLEX_OR_GRID.test(info.display));
      const glyphRow = element !== null && letterRow(element, info);
      const letters = element !== null && info.display !== 'flex' && splitLetters(element);
      if (root && descend) {
        policy.shadow(root);
        children.push(root);
      }
      let divided = false;
      let slot: HTMLSlotElement | null = null;
      const collapsed = element?.localName === 'details' && !element.hasAttribute('open');
      reset();
      for (let node = host.firstChild; node; node = node.nextSibling) {
        if (collapsed && node.nodeType === Node.TEXT_NODE) continue;
        // Two projected siblings may land in different controls. Never
        // translate them together or append a combined copy to the last slot.
        if (root && (node instanceof Element || node instanceof Text) && node.assignedSlot) {
          if (slot && node.assignedSlot !== slot) {
            divided = true;
            finish(host, false, false, passages, control);
          }
          slot = node.assignedSlot;
        }
        const before = content;
        if (node.nodeType === Node.TEXT_NODE) {
          // Next to a shadow tree only slotted text is rendered.
          if (!glyphRow && (!root || (node as Text).assignedSlot)) addText(node as Text, info);
        } else if (node.nodeType === Node.ELEMENT_NODE) {
          const child = classify(node as Element);
          if (glyphRow && child.kind === BLOCK) {
            addText(node.firstChild as Text, child);
          } else if (divides(node as Element, child)) {
            divided = true;
            finish(host, sameLine, false, passages, control);
            if (descend && child.kind !== WALL) children.push(node as Element);
            if (descend && child === SKIPPED_FRAME) children.push(...headerIntro(node as Element));
          } else {
            flow(node as Element, child, info, letters, copied);
          }
        }
        if (content > before) {
          first ??= node;
          last = node;
        }
      }
      finish(host, sameLine, !divided, passages, control);
      if (glyphRow && passages[0]) passages[0].glyphRow = true;
      if (passages.length && info.style?.fontSize === '0px') {
        for (const passage of passages) {
          const source = passage.sources[0]!.node;
          const owner = source.assignedSlot ?? parentAcross(source);
          if (owner) passage.visibleFontPx = parseFloat(getComputedStyle(owner).fontSize);
        }
      }
      if (passages.length && element) {
        const header = element.closest('header');
        if (header && headerIntro(header).some(part => part.contains(element))) {
          for (const passage of passages) passage.introHeader = header;
        }
      }
      return { passages, children };
    },

    anchorOf(passage) {
      const host = passage.host;
      if (host.nodeType === Node.ELEMENT_NODE && hasBox(host as Element)) return host as Element;
      for (const node of passage.nodes) {
        if (node.nodeType === Node.ELEMENT_NODE && hasBox(node as Element)) return node as Element;
      }
      for (let above = parentAcross(host); above; above = parentAcross(above)) if (hasBox(above)) return above;
      return null;
    },
  };
}
