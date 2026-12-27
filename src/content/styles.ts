import { CUSTOM_STYLE_ELEMENT_ID, ERROR_TAG, SPINNER_TAG, STYLE_ELEMENT_ID, TRANSLATION_TAG } from './model';
import { RENDER, SIZE } from './in-place-styles';
import { FRAGMENT, INK } from './translation-ink';

const T = `${TRANSLATION_TAG}:where([data-pt-style])`;
const LEGACY = 'pt-translation';
const D = '[' + RENDER + '~="v1"]';
// A bare control label must not become the event target for a delegated click. Leave
// translated links, spinners and retry controls alone.
const CLICKABLE = ':is(button,[role="button" i],[role="option" i],[role="tab" i],[role="menuitem" i])';

// An icon beside a bare caption mustn't change event delegation. A translated
// link, retry control or spinner is never a passive caption.
const CAPTION = ':is(:only-child,svg + pttranslation:last-child,pttranslation:first-child:has(+ svg:last-child)):not(:has(*))';

export const TRANSLATION_CSS = `
${T}:where(:not([hidden])){display:block;margin:.3em 0 .1em;white-space:pre-line;overflow-wrap:anywhere;text-decoration:none;}
${T}:where([data-pt-inline]:not([hidden])){display:inline;margin:0 0 0 .5em;}
${T}[data-pt-intro]:not([data-pt-inline]){font-size:min(1em,1rem);line-height:1.4;letter-spacing:normal;white-space:normal;margin:.2em 0 0;}
:is(h1,h2,[role="heading" i])>${T}[data-pt-intro]:not([data-pt-inline]){font-size:min(1em,1.5rem);line-height:1.25;}
${CLICKABLE} ${T}[data-pt-style]${CAPTION}{pointer-events:none;}
:is(h1,h2,h3,h4,h5,h6):has(>${T}[data-pt-row="flex"]:only-child){flex-wrap:wrap!important;}
${T}[data-pt-row="flex"]:only-child{inline-size:100%;min-inline-size:0;box-sizing:border-box;}
${T}[data-pt-row="letters"]{flex:0 0 100%;min-inline-size:0;box-sizing:border-box;}
:is(svg,img):first-child+${T}[data-pt-row="grid"]:last-child{grid-column:1/-1;min-inline-size:0;}
/* Let even a single site class hide a slide or spoiler after translation. */
:where(${D}[${RENDER}~="faded"]),${T}:where([data-pt-style="faded"]){opacity:.68;}
${D}[${RENDER}~="underline"],${T}[data-pt-style="underline"]{text-decoration:underline solid rgba(59,130,246,.75);text-underline-offset:.28em;}
${D}[${RENDER}~="dashed"],${T}[data-pt-style="dashed"]{text-decoration:underline dashed rgba(59,130,246,.75);text-underline-offset:.28em;}
${D}[${RENDER}~="wavy"],${T}[data-pt-style="wavy"]{text-decoration:underline wavy rgba(59,130,246,.7);text-underline-offset:.28em;}
${T}[data-pt-style="border"]:not([data-pt-inline]){border-left:3px solid rgba(59,130,246,.7);padding-left:.6em;}
${D}[${RENDER}~="highlight"],${T}[data-pt-style="highlight"]{background:rgba(250,204,21,.24);border-radius:3px;box-decoration-break:clone;-webkit-box-decoration-break:clone;}
${T}[data-pt-style="card"]:not([data-pt-inline]){background:rgba(127,127,127,.1);border-radius:6px;padding:.45em .7em;margin:.45em 0 .25em;}
:where(${D}[${RENDER}~="blur"],${T}[data-pt-style="blur"]){filter:blur(4px);}
:where(${D}[${RENDER}~="blur"]:hover,${T}[data-pt-style="blur"]:hover,${CLICKABLE}:hover ${T}[data-pt-style="blur"]${CAPTION}){filter:none;}
${D}[${RENDER}~="italic"],${T}[data-pt-style="italic"]{font-style:italic;}
${D}[${RENDER}~="bold"],${T}[data-pt-style="bold"]{font-weight:600;}
${T} > ${SPINNER_TAG}:where(:not([hidden])){display:inline-block;width:.8em;height:.8em;border:2px solid currentColor;border-right-color:transparent;border-radius:50%;opacity:.45;vertical-align:-.1em;animation:pt-spin .8s linear infinite;}
${T} > ${ERROR_TAG}{cursor:pointer;color:#dc2626;font-size:.85em;}
${T} > [data-pt-retry-model]{display:inline-block;cursor:pointer;margin-inline-start:.75em;padding-inline-start:.75em;border-inline-start:1px solid color-mix(in srgb,currentColor 25%,transparent);color:inherit;font-size:.85em;line-height:1.1;white-space:nowrap;}
${T} > [data-pt-retry-model]::after{content:'';display:inline-block;width:.35em;height:.35em;vertical-align:.2em;margin-inline-start:.45em;border:solid currentColor;border-width:0 1.5px 1.5px 0;transform:rotate(45deg);}
${T} > :is(${ERROR_TAG},[data-pt-retry-model]):hover{text-decoration:underline;}
${T} > :is(${ERROR_TAG},[data-pt-retry-model]):focus-visible{outline:2px solid currentColor;outline-offset:2px;}
@keyframes pt-spin{to{transform:rotate(360deg)}}
${D}[${RENDER}~="rtl"]{direction:rtl;unicode-bidi:isolate;}
/* Match the specificity of a tag rule. A class hiding text must still win. */
:where(${D}[${SIZE}]):not(body){font-size:attr(${SIZE} type(<percentage>));}
${D}[${RENDER}~="border"][${RENDER}~="box"]{box-sizing:border-box;box-shadow:inset 3px 0 rgba(59,130,246,.7);padding-inline-start:.6em;}
${D}[${RENDER}~="border"][${RENDER}~="box"]:dir(rtl){box-shadow:inset -3px 0 rgba(59,130,246,.7);}
${D}[${RENDER}~="card"][${RENDER}~="box"]{box-sizing:border-box;background-color:rgba(127,127,127,.1);border-radius:6px;padding:.45em .7em;}
`;

/** Keep saved selector syntax without rewriting quoted text, classes, URLs,
 * declarations or the user's settings. Work on the browser's parsed rules. */
export function adaptTranslationSelectors(style: HTMLStyleElement) {
  if (!/pt-(?:translation|error|spinner)/i.test(style.textContent ?? '')) return;
  const aliases: Record<string, string> = { [LEGACY]: T, 'pt-error': ERROR_TAG, 'pt-spinner': SPINNER_TAG };
  const token = /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\[(?:\\.|"(?:\\.|[^"\\])*"|[^\]"\\])*\]|(?<![\w.#\\-])pt-(?:translation|error|spinner)(?![\w-])/gi;
  function visit(rules: CSSRuleList) {
    for (const rule of rules) {
      if (rule instanceof CSSStyleRule) {
        const selector = rule.selectorText.replace(token, part => aliases[part.toLowerCase()] ?? part);
        if (selector !== rule.selectorText) rule.selectorText = selector;
      }
      if ('cssRules' in rule) visit((rule as CSSGroupingRule).cssRules);
    }
  }
  if (style.sheet) visit(style.sheet.cssRules);
}

function element(root: Document | ShadowRoot, id: string, css: string) {
  if (root.querySelector(`style#${id}`)) return;
  const style = document.createElement('style');
  style.id = id;
  style.textContent = css;
  if (root instanceof Document) (root.head ?? root.documentElement).appendChild(style);
  else root.appendChild(style);
  if (id === CUSTOM_STYLE_ELEMENT_ID) adaptTranslationSelectors(style);
}

export function injectStyle(root: Document | ShadowRoot, customCss = ''): void {
  element(root, STYLE_ELEMENT_ID, TRANSLATION_CSS);
  if (customCss) element(root, CUSTOM_STYLE_ELEMENT_ID, customCss);
}

export function removeStyle(root: Document | ShadowRoot): void {
  root.querySelector(`style#${STYLE_ELEMENT_ID}`)?.remove();
  root.querySelector(`style#${CUSTOM_STYLE_ELEMENT_ID}`)?.remove();
}

/** The user's size and color for translations, as rules on the same tag. */
export function appearanceCss(color: string, fontScale: number, extra: string, style = 'plain'): string {
  const rules: string[] = [];
  // Change the hue without turning a transparent spoiler opaque. A site's
  // own paint rules beat the in-place default. Restore solid fill only on
  // real gradient headings, where transparency is how the text is drawn.
  const rgb = /^#[0-9a-f]{6}$/i.test(color)
    ? color.slice(1).match(/../g)!.map(component => parseInt(component, 16)).join(' ') : '';
  // The variable also makes Chromium recompute the inherited alpha when
  // the page changes a class without changing our element.
  const relative = rgb && typeof CSS !== 'undefined' && CSS.supports?.('color', 'rgb(from currentColor 1 2 3 / alpha)');
  const tint = relative ? `rgb(from var(--pt-original-ink) ${rgb} / alpha)` : color;
  const ink = color ? `--pt-original-ink:currentColor;color:${tint};` : '';
  if (fontScale !== 100) rules.push(`font-size:${fontScale}%;`);
  const own = rules.length > 0 ? `${T}{${rules.join('')}}\n` : '';
  const direct = color ? `
:where(${T},${D}){${ink}}
:where(${T}[${INK}="tint"],${D}[${INK}="tint"]){-webkit-text-fill-color:${tint};}
:where(${T}[${INK}="tint"]) :where(a[href]),:where(${D}[${INK}="tint"])>*{-webkit-text-fill-color:currentColor;}
${T}[${INK}="gradient"],${D}[${INK}="gradient"]{color:${color}!important;-webkit-text-fill-color:currentColor!important;}
` : '';
  const fragment = color ? [ink] : [];
  if (style === 'highlight') fragment.push('background-color:rgba(250,204,21,.24);');
  if (['underline', 'dashed', 'wavy'].includes(style)) {
    fragment.push(`text-decoration:underline ${style === 'underline' ? 'solid' : style} rgba(59,130,246,.75);`);
  }
  const highlight = fragment.length ? `::highlight(${FRAGMENT}){${fragment.join('')}}\n` : '';
  return own + direct + highlight + extra + directPaint(extra);
}

/** Preserve simple pt-translation paint overrides. Never copy layout, positioning or
 * visibility rules onto a site's own containers. Complex selectors remain explicit. */
function directPaint(extra: string): string {
  if ((!extra.includes(TRANSLATION_TAG) && !extra.includes(LEGACY)) || typeof CSSStyleSheet === 'undefined') return '';
  const result: string[] = [];
  try {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(extra);
    for (const rule of sheet.cssRules) {
      if (!(rule instanceof CSSStyleRule) || (rule.selectorText !== TRANSLATION_TAG && rule.selectorText !== LEGACY)) continue;
      for (const name of rule.style) {
        if (!/^(color|background-color|font-weight|font-style|text-decoration(-[a-z]+)?|text-shadow)$/.test(name)) continue;
        const priority = rule.style.getPropertyPriority(name) ? '!important' : '';
        result.push(`${name}:${rule.style.getPropertyValue(name)}${priority};`);
      }
    }
  } catch {
    return '';
  }
  return result.length ? `\n${D}{${result.join('')}}` : '';
}
