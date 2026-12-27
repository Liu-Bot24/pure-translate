/** Hyphenless HTML names cannot be pending custom elements or be upgraded
 * by the page. They avoid both :not(:defined) and global div/span/p styles. */
export const TRANSLATION_TAG = 'pttranslation';
export const SPINNER_TAG = 'ptspinner';
export const ERROR_TAG = 'pterror';
export const STYLE_ELEMENT_ID = 'pure-translate-style';
export const CUSTOM_STYLE_ELEMENT_ID = 'pure-translate-custom-style';

export function isShortLabel(text: string): boolean {
  return text.length <= 24 && !text.includes('\n') && text.split(' ').length <= 4;
}

/** Where paragraphs start: an element, or a shadow tree's root. */
export type Host = Element | ShadowRoot;

/** An element of the source that a translation carries over, addressed by a placeholder id. */
export interface Part {
  element: Element;
  /** Stands for <xN/>: copied whole. Otherwise it is <gN>…</gN>: copied empty around the translated words. */
  atom: boolean;
  /** A picture that is only worth repeating once the source is hidden. */
  media: boolean;
  /** The formula's hidden accessibility tree is never a source of text. */
  formula?: boolean;
  /** Verbatim code or emoji for the separate reader. */
  words?: string;
  /** Only these descendants were visible when the placeholder was read. */
  copyNodes?: ReadonlySet<Node>;
  /** Component trees that supply slots for these local words. */
  copyRoots?: ReadonlySet<ShadowRoot>;
}

/** An original text run, before whitespace folding or substitution of formatting tags. */
export interface SourceText {
  node: Text;
  parent: Node;
  value: string;
  link: Element | null;
  href: string | null;
}

/** A piece of a page that is translated as one. */
export interface Passage {
  host: Host;
  /** Consecutive children of the host that make up the passage, in document order. */
  nodes: Node[];
  /** Only text actually included by the segmenter. Never sent to the provider. */
  sources: SourceText[];
  /** Plain reading. */
  text: string;
  /** What the translator gets: the text with formatting as placeholders. */
  payload: string;
  parts: Map<number, Part>;
  /** One element around the whole passage, left out of the payload and put around the translation instead. */
  envelope: Element | null;
  /** The passage is everything readable in its host, so the translation is appended to the host. */
  fillsHost: boolean;
  /** The translation goes on the same line rather than below. */
  sameLine: boolean;
  /** Keep the original control untouched, including while waiting. */
  separateOnly?: boolean;
  /** An introductory heading or lead sharing a header with other page controls. */
  introHeader?: Element;
  /** Individual flex items form one heading, not separate captions. */
  glyphRow?: boolean;
  /** Size of visible source text when inheriting from the host would hide a bilingual translation. */
  visibleFontPx?: number;
}
