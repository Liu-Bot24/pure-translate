import type { EffectiveSettings } from '@/lib/rules';
import { deepActiveElement } from './overlay';
import type { PageTranslator } from './page-translator';

/** Long enough that Ctrl+C or Ctrl+click never counts as holding the key. */
const HOLD_MS = 350;

/** Whether the keyboard is in something the user writes in. */
function isTyping(): boolean {
  const active = deepActiveElement();
  return (
    active instanceof HTMLInputElement ||
    active instanceof HTMLTextAreaElement ||
    active instanceof HTMLSelectElement ||
    (active instanceof HTMLElement && active.isContentEditable)
  );
}

/** Holding the configured key over a paragraph translates it; moving on picks up the next one. */
export class ParagraphHotkey {
  private x = 0;
  private y = 0;
  private timer: number | undefined;
  private holding = false;
  private listening = false;

  constructor(
    private settings: EffectiveSettings,
    private readonly translator: PageTranslator,
  ) {
    this.listen(settings.paragraphKey !== 'off');
  }

  updateSettings(next: EffectiveSettings) {
    this.settings = next;
    if (next.paragraphKey === 'off') this.cancel();
    this.listen(next.paragraphKey !== 'off');
  }

  destroy() {
    this.cancel();
    this.listen(false);
  }

  /** The page's every mouse move and key press is only looked at while a key is chosen. */
  private listen(on: boolean) {
    if (on === this.listening) return;
    this.listening = on;
    const method = on ? 'addEventListener' : 'removeEventListener';
    window[method]('mousemove', this.onMouseMove as EventListener, { capture: true, passive: true });
    window[method]('keydown', this.onKeyDown as EventListener, { capture: true, passive: true });
    window[method]('keyup', this.cancel, { capture: true, passive: true });
    window[method]('mousedown', this.cancel, { capture: true, passive: true });
    window[method]('wheel', this.cancel, { capture: true, passive: true });
    window[method]('blur', this.cancel);
  }

  private onMouseMove = (event: MouseEvent) => {
    this.x = event.clientX;
    this.y = event.clientY;
    // The page may have put the keyboard into a field since the key went down.
    if (this.holding && !isTyping()) this.translator.translateParagraphAt(this.x, this.y, false);
  };

  private onKeyDown = (event: KeyboardEvent) => {
    if (event.repeat) return;
    if (event.key !== this.settings.paragraphKey) {
      // Any other key means a shortcut, not a hover.
      this.cancel();
      return;
    }
    this.cancel();
    // In a field the key is being typed with: Shift held for a capital is not a request.
    if (isTyping()) return;
    this.timer = window.setTimeout(() => {
      this.holding = true;
      if (isTyping() || !document.getSelection()?.isCollapsed) return;
      this.translator.translateParagraphAt(this.x, this.y, true);
    }, HOLD_MS);
  };

  private cancel = () => {
    clearTimeout(this.timer);
    this.holding = false;
  };
}
