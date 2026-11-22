import { CUSTOM_STYLE_ELEMENT_ID, HIDE_ATTRIBUTE, STYLE_ELEMENT_ID, TRANSLATION_TAG } from './model';

const T = TRANSLATION_TAG;

export const TRANSLATION_CSS = `
${T}{display:block;margin:.3em 0 .1em;white-space:pre-line;overflow-wrap:anywhere;text-decoration:none;}
${T}[data-pt-inline]{display:inline;margin:0 0 0 .5em;}
${T}[data-pt-style="faded"]{opacity:.68;}
${T}[data-pt-style="underline"]{text-decoration:underline solid rgba(59,130,246,.75);text-underline-offset:.28em;}
${T}[data-pt-style="dashed"]{text-decoration:underline dashed rgba(59,130,246,.75);text-underline-offset:.28em;}
${T}[data-pt-style="wavy"]{text-decoration:underline wavy rgba(59,130,246,.7);text-underline-offset:.28em;}
${T}[data-pt-style="border"]:not([data-pt-inline]){border-left:3px solid rgba(59,130,246,.7);padding-left:.6em;}
${T}[data-pt-style="highlight"]{background:rgba(250,204,21,.24);border-radius:3px;box-decoration-break:clone;-webkit-box-decoration-break:clone;}
${T}[data-pt-style="card"]:not([data-pt-inline]){background:rgba(127,127,127,.1);border-radius:6px;padding:.45em .7em;margin:.45em 0 .25em;}
${T}[data-pt-style="blur"]{filter:blur(4px);transition:filter .15s;}
${T}[data-pt-style="blur"]:hover{filter:none;}
${T}[data-pt-style="italic"]{font-style:italic;}
${T}[data-pt-style="bold"]{font-weight:600;}
${T} pt-spinner{display:inline-block;width:.8em;height:.8em;border:2px solid currentColor;border-right-color:transparent;border-radius:50%;opacity:.45;vertical-align:-.1em;animation:pt-spin .8s linear infinite;}
${T} pt-error{cursor:pointer;color:#dc2626;font-size:.85em;}
@keyframes pt-spin{to{transform:rotate(360deg)}}
[${HIDE_ATTRIBUTE}]{font-size:0!important;line-height:0!important;margin:var(--pt-margin)!important;padding:var(--pt-padding)!important;}
[${HIDE_ATTRIBUTE}] *:not(${T},${T} *){font-size:0!important;line-height:0!important;padding:0!important;margin:0!important;border:0!important;background:none!important;}
[${HIDE_ATTRIBUTE}] :is(img,svg):not(${T} *){width:0!important;height:0!important;}
[${HIDE_ATTRIBUTE}]>${T}{margin:0!important;}
br[${HIDE_ATTRIBUTE}]{display:none!important;}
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
export function appearanceCss(color: string, fontScale: number, extra: string): string {
  const rules: string[] = [];
  if (color) rules.push(`color:${color}!important;`);
  if (fontScale !== 100) rules.push(`font-size:${fontScale}%;`);
  const own = rules.length > 0 ? `${T}{${rules.join('')}}\n` : '';
  return own + extra;
}
