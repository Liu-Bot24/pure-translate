/** Custom tag for injected translations: page CSS aimed at div/span/p never matches it. */
export const TRANSLATION_TAG = 'pt-translation';
/** What stands in a translation that is still on its way. */
export const WAITING_TAG = 'pt-spinner';
/** Marks source that translation-only display collapses with CSS alone. */
export const HIDE_ATTRIBUTE = 'data-pt-only';
export const STYLE_ELEMENT_ID = 'pure-translate-style';
export const CUSTOM_STYLE_ELEMENT_ID = 'pure-translate-custom-style';

/** Where paragraphs start: an element, or a shadow tree's root. */
export type Host = Element | ShadowRoot;

/** An element of the source that a translation carries over, addressed by a placeholder id. */
export interface Part {
  element: Element;
  /** Stands for <xN/>: copied whole. Otherwise it is <gN>…</gN>: copied empty around the translated words. */
  atom: boolean;
  /** A picture that is only worth repeating once the source is hidden. */
  media: boolean;
}

/** A piece of a page that is translated as one. */
export interface Passage {
  host: Host;
  /** Consecutive children of the host that make up the passage, in document order. */
  nodes: Node[];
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
}
