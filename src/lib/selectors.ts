/** Whether text typed as a CSS selector is one. Blank is fine: it means no selector. */
export function isValidSelector(selector: string): boolean {
  if (!selector.trim()) return true;
  try {
    document.createDocumentFragment().querySelector(selector);
    return true;
  } catch {
    return false;
  }
}
