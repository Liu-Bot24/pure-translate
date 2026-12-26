import { CUSTOM_STYLE_ELEMENT_ID, STYLE_ELEMENT_ID, TRANSLATION_TAG } from './model';
import { FRAGMENT, RENDER, SIZE } from './in-place-styles';

const T = TRANSLATION_TAG;
const D = '[' + RENDER + '~="v1"]';
// A bare control label must not become the event target for a delegated click. Leave
// translated links, spinners and retry controls alone.
const CLICKABLE = ':is(button,[role="button"],[role="option"],[role="tab"],[role="menuitem"])';

export const TRANSLATION_CSS = `
${T}{display:block;margin:.3em 0 .1em;white-space:pre-line;overflow-wrap:anywhere;text-decoration:none;}
${T}[data-pt-inline]{display:inline;margin:0 0 0 .5em;}
${T}[data-pt-intro]:not([data-pt-inline]){font-size:min(1em,1rem);line-height:1.4;letter-spacing:normal;white-space:normal;margin:.2em 0 0;}
:is(h1,h2,[role="heading" i])>${T}[data-pt-intro]:not([data-pt-inline]){font-size:min(1em,1.5rem);line-height:1.25;}
${CLICKABLE} ${T}[data-pt-style]:only-child:not(:has(*)){pointer-events:none;}
:is(h1,h2,h3,h4,h5,h6):has(>${T}[data-pt-row="flex"]:only-child){flex-wrap:wrap!important;}
${T}[data-pt-row="flex"]:only-child{inline-size:100%;min-inline-size:0;box-sizing:border-box;}
${T}[data-pt-row="letters"]{flex:0 0 100%;min-inline-size:0;box-sizing:border-box;}
:is(svg,img):first-child+${T}[data-pt-row="grid"]:last-child{grid-column:1/-1;min-inline-size:0;}
${D}[${RENDER}~="faded"],${T}[data-pt-style="faded"]{opacity:.68;}
${D}[${RENDER}~="underline"],${T}[data-pt-style="underline"]{text-decoration:underline solid rgba(59,130,246,.75);text-underline-offset:.28em;}
${D}[${RENDER}~="dashed"],${T}[data-pt-style="dashed"]{text-decoration:underline dashed rgba(59,130,246,.75);text-underline-offset:.28em;}
${D}[${RENDER}~="wavy"],${T}[data-pt-style="wavy"]{text-decoration:underline wavy rgba(59,130,246,.7);text-underline-offset:.28em;}
${T}[data-pt-style="border"]:not([data-pt-inline]){border-left:3px solid rgba(59,130,246,.7);padding-left:.6em;}
${D}[${RENDER}~="highlight"],${T}[data-pt-style="highlight"]{background:rgba(250,204,21,.24);border-radius:3px;box-decoration-break:clone;-webkit-box-decoration-break:clone;}
${T}[data-pt-style="card"]:not([data-pt-inline]){background:rgba(127,127,127,.1);border-radius:6px;padding:.45em .7em;margin:.45em 0 .25em;}
${D}[${RENDER}~="blur"],${T}[data-pt-style="blur"]{filter:blur(4px);transition:filter .15s;}
${D}[${RENDER}~="blur"]:hover,${T}[data-pt-style="blur"]:hover,${CLICKABLE}:hover>${T}[data-pt-style="blur"]:only-child:not(:has(*)){filter:none;}
${D}[${RENDER}~="italic"],${T}[data-pt-style="italic"]{font-style:italic;}
${D}[${RENDER}~="bold"],${T}[data-pt-style="bold"]{font-weight:600;}
${T} pt-spinner{display:inline-block;width:.8em;height:.8em;border:2px solid currentColor;border-right-color:transparent;border-radius:50%;opacity:.45;vertical-align:-.1em;animation:pt-spin .8s linear infinite;}
${T} pt-error{cursor:pointer;color:#dc2626;font-size:.85em;}
@keyframes pt-spin{to{transform:rotate(360deg)}}
${D}[${RENDER}~="rtl"]{direction:rtl;unicode-bidi:isolate;}
${D}[${SIZE}]{font-size:attr(${SIZE} px)!important;}
${D}[${RENDER}~="border"][${RENDER}~="box"]{box-sizing:border-box;box-shadow:inset 3px 0 rgba(59,130,246,.7);padding-inline-start:.6em;}
${D}[${RENDER}~="border"][${RENDER}~="box"]:dir(rtl){box-shadow:inset -3px 0 rgba(59,130,246,.7);}
${D}[${RENDER}~="card"][${RENDER}~="box"]{box-sizing:border-box;background-color:rgba(127,127,127,.1);border-radius:6px;padding:.45em .7em;}
`;

function element(root: Document | ShadowRoot, id: string, css: string) {
  if (root.querySelector(`style#${id}`)) return;
  const style = document.createElement('style');
  style.id = id;
  style.textContent = css;
  if (root instanceof Document) (root.head ?? root.documentElement).appendChild(style);
  else root.appendChild(style);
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
  if (color) rules.push(`color:${color}!important;-webkit-text-fill-color:currentColor!important;`);
  if (fontScale !== 100) rules.push(`font-size:${fontScale}%;`);
  const own = rules.length > 0 ? `${T}{${rules.join('')}}\n` : '';
  const direct = color ? `${D}{color:${color}!important;-webkit-text-fill-color:currentColor!important;}\n` : '';
  const fragment = color ? [`color:${color};`] : [];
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
  if (!extra.includes(T) || typeof CSSStyleSheet === 'undefined') return '';
  const result: string[] = [];
  try {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(extra);
    for (const rule of sheet.cssRules) {
      if (!(rule instanceof CSSStyleRule) || rule.selectorText !== T) continue;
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
