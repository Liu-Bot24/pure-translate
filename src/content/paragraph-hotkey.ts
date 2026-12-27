import type { EffectiveSettings } from '@/lib/rules';
import { frameAllowed } from './dispatch';
import { deepActiveElement } from './overlay';
import type { PageTranslator } from './page-translator';
import { renderedSelection } from './selection-range';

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
  private x = -1;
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
    if (next.paragraphKey === 'off') this.reset();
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
    window[method]('blur', this.reset);
    document[method]('mouseleave', this.reset);
  }

  private onMouseMove = (event: MouseEvent) => {
    if (!event.isTrusted) return;
    this.x = event.clientX;
    this.y = event.clientY;
    // The page may have put the keyboard into a field since the key went down.
    if (this.holding && !isTyping() && renderedSelection(deepActiveElement() ?? document)?.isCollapsed) {
      this.translator.translateParagraphAt(this.x, this.y, false);
    }
  };

  private onKeyDown = (event: KeyboardEvent) => {
    if (!event.isTrusted || event.repeat) return;
    if (event.key !== this.settings.paragraphKey) {
      // Any other key means a shortcut, not a hover.
      this.cancel();
      return;
    }
    this.cancel();
    // In a field the key is being typed with: Shift held for a capital is not a request.
    if (isTyping()) return;
    const timer = this.timer = window.setTimeout(async () => {
      if (window !== window.top && (!await frameAllowed(true) || this.timer !== timer)) return;
      if (isTyping() || !renderedSelection(deepActiveElement() ?? document)?.isCollapsed) return;
      this.holding = true;
      // No pointer has entered this document yet. Never substitute (0,0).
      if (this.x >= 0) this.translator.translateParagraphAt(this.x, this.y, true);
    }, this.settings.paragraphHoldMs);
  };

  private reset = () => {
    this.cancel();
    this.x = -1;
  };

  private cancel = () => {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.holding = false;
  };
}
