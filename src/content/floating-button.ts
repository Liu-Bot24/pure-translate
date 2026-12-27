import { t, type Text } from '@/lib/i18n';
import { IDLE_PAGE_STATE, type PageState } from '@/lib/messages';
import { retryChoices } from '@/lib/router';
import { chooseRetry } from './retry-menu';
import type { EffectiveSettings } from '@/lib/rules';
import { DISPLAY_MODE_LABELS, saveSettings, type DisplayMode, type FloatingSide } from '@/lib/settings';
import { createOverlay, icon, ICONS, isFullscreen, OVERLAY_TAG } from './overlay';

const CSS = `
.dock{position:fixed;display:flex;align-items:center;gap:6px;touch-action:none;}
.dock.right{right:0;flex-direction:row-reverse;}
.dock.left{left:0;flex-direction:row;}
.dock[hidden]{display:none;}
.ball{position:relative;flex:none;width:36px;height:36px;display:flex;align-items:center;justify-content:center;padding:0;background:var(--bg);color:var(--accent);box-shadow:var(--shadow);font-weight:600;opacity:.8;transition:opacity .15s;}
.dock.right .ball{border-radius:18px 0 0 18px;}
.dock.left .ball{border-radius:0 18px 18px 0;}
.dock:hover .ball{opacity:1;}
.ball:hover{background:var(--bg);}
.ball.active{background:var(--fill);color:#fff;opacity:.94;}
.ball.busy::after{content:'';position:absolute;inset:3px;border-radius:50%;background:conic-gradient(rgba(255,255,255,.9) var(--progress,0%),rgba(255,255,255,.22) 0);-webkit-mask:radial-gradient(farthest-side,transparent calc(100% - 3px),#000 calc(100% - 2px));mask:radial-gradient(farthest-side,transparent calc(100% - 3px),#000 calc(100% - 2px));}
.ball .dot{position:absolute;top:2px;width:9px;height:9px;border-radius:50%;background:var(--danger);border:1px solid var(--bg);}
.dock.right .ball .dot{left:3px;}
.dock.left .ball .dot{right:3px;}
.ball .dot[hidden]{display:none;}
.menu{display:none;align-items:center;gap:2px;padding:4px;border-radius:12px;background:var(--bg);box-shadow:var(--shadow);font-size:12px;white-space:nowrap;}
.dock:hover .menu,.dock:focus-within .menu,.menu:has(.retry-alt[aria-expanded=true]){display:flex;}
.dock.dragging .menu{display:none;}
.menu button{height:26px;padding:0 8px;display:flex;align-items:center;}
.menu button.icon{padding:0 5px;color:var(--muted);}
.menu .sep{width:1px;height:16px;background:var(--line);margin:0 2px;}
.menu .mode.on{background:var(--fill);color:#fff;}
.menu .retry{color:var(--danger);}
.menu .retry-alt{padding:0 8px;margin-left:-5px;}
.menu .retry-alt::after{content:'';width:5px;height:5px;margin-top:-3px;border:solid currentColor;border-width:0 1.5px 1.5px 0;transform:rotate(45deg);}
.menu .retry[hidden],.menu .retry-alt[hidden]{display:none;}
`;

const MODE_BUTTONS: Record<DisplayMode, Text> = { bilingual: '双语', translationOnly: '译文^mode' };
const CHECK_INTERVAL_MS = 1500;
const DRAG_THRESHOLD = 4;
const BALL_SIZE = 36;
/** Below this overlap the button merely touches a video's edge. */
const MIN_VIDEO_SIZE = 80;

export interface FloatingActions {
  toggle(): void;
  setMode(mode: DisplayMode): void;
  retry(engine?: string, failureSet?: string): void;
  openSettings(): void;
  hideOnSite(): void;
}

/** Page toggle on the screen edge with display options on hover; stays away from fullscreen and video. */
export class FloatingButton {
  private overlay = createOverlay(CSS);
  private dock = document.createElement('div');
  private ball = document.createElement('button');
  private dot = document.createElement('span');
  private retryButton = document.createElement('button');
  private retryAlt: HTMLButtonElement;
  private settingsButton: HTMLButtonElement;
  private hideButton: HTMLButtonElement;
  private modes = new Map<DisplayMode, HTMLButtonElement>();
  private timer: number | undefined;
  private visible = false;
  /** Wording that changed during fullscreen, written on the way out. */
  private staleWording = false;
  private state = IDLE_PAGE_STATE;

  constructor(
    private settings: EffectiveSettings,
    private readonly actions: FloatingActions,
  ) {
    const surface = document.createElement('div');
    surface.className = 'surface';
    this.ball.className = 'ball float';
    this.ball.textContent = '译';
    this.dot.className = 'dot';
    this.dot.hidden = true;
    this.ball.appendChild(this.dot);
    this.ball.addEventListener('pointerdown', this.onPointerDown);

    const menu = document.createElement('div');
    menu.className = 'menu';
    // How a translation looks; choosing here never starts one.
    for (const mode of Object.keys(MODE_BUTTONS) as DisplayMode[]) {
      const button = this.menuButton(`mode ${mode}`, '', () => this.actions.setMode(mode));
      this.modes.set(mode, button);
      menu.appendChild(button);
    }
    this.retryButton = this.menuButton('retry', '', () => this.actions.retry());
    this.retryButton.hidden = true;
    this.retryAlt = this.menuButton('retry-alt', '', () => {
      const { failed, failureSet } = this.state;
      if (failed) chooseRetry(this.retryAlt, this.settings, failed, engine => this.actions.retry(engine, failureSet));
    });
    this.retryAlt.setAttribute('aria-haspopup', 'menu');
    this.retryAlt.setAttribute('aria-expanded', 'false');
    const separator = document.createElement('span');
    separator.className = 'sep';
    this.settingsButton = this.menuButton('icon settings', icon(ICONS.settings), () => this.actions.openSettings());
    this.hideButton = this.menuButton('icon hide', icon(ICONS.close), () => this.actions.hideOnSite());
    menu.append(this.retryButton, this.retryAlt, separator, this.settingsButton);
    if (location.hostname) menu.appendChild(this.hideButton);

    this.dock.append(this.ball, menu);
    surface.appendChild(this.dock);
    this.overlay.root.appendChild(surface);
    this.apply();
    this.renderState();
  }

  private menuButton(className: string, content: string | SVGSVGElement, onClick: () => void) {
    const button = document.createElement('button');
    button.className = className;
    button.append(content);
    button.addEventListener('click', event => { if (event.isTrusted) onClick(); });
    return button;
  }

  updateSettings(next: EffectiveSettings) {
    this.settings = next;
    this.apply();
    this.renderState();
  }

  setState(state: PageState) {
    this.state = state;
    this.renderState();
  }

  destroy() {
    this.stopWatching();
    this.unwatchExit();
    this.overlay.remove();
  }

  private renderState() {
    const { active, total, done, failed } = this.state;
    const busy = active && total > 0 && done + failed < total;
    this.ball.classList.toggle('active', active);
    this.ball.classList.toggle('busy', busy);
    this.ball.style.setProperty('--progress', `${total > 0 ? Math.round(((done + failed) / total) * 100) : 0}%`);
    this.dot.hidden = failed === 0;
    this.retryButton.hidden = failed === 0;
    this.retryAlt.hidden = !failed || !retryChoices(this.settings).length;
    for (const [id, button] of this.modes) button.classList.toggle('on', id === this.settings.displayMode);
    this.renderWording();
  }

  private renderWording() {
    // Nothing on the page is rewritten while something is fullscreen, hidden or not.
    this.staleWording = isFullscreen();
    if (this.staleWording) return;
    const { active, failed } = this.state;
    // Says what a click does now.
    this.ball.title = t('{action}（可拖动）', { action: active ? t('显示原文') : t('翻译此页面') });
    this.retryButton.textContent = t('重试 {n} 段', { n: failed });
    this.retryButton.title = t('重试翻译失败的段落');
    this.retryAlt.title = t('换模型重试');
    this.retryAlt.setAttribute('aria-label', this.retryAlt.title);
    this.settingsButton.title = t('打开设置');
    this.hideButton.title = t('在此网站隐藏悬浮球（可在工具栏弹窗里恢复）');
    for (const [id, button] of this.modes) {
      button.textContent = t(MODE_BUTTONS[id]);
      button.title = t(DISPLAY_MODE_LABELS[id]);
    }
  }

  private get wanted() {
    return this.settings.floatingButton && !this.settings.hideFloating;
  }

  private apply() {
    this.dock.className = `dock ${this.settings.floatingButtonSide}`;
    this.dock.style.top = `clamp(0px, ${this.settings.floatingButtonTop * 100}vh, 100vh - ${BALL_SIZE}px)`;
    if (this.wanted === this.visible) return;
    this.visible = this.wanted;
    this.unwatchExit();
    if (this.visible) {
      // During fullscreen the ball is neither put on the page nor taken off it; sync does that on the way out.
      this.sync();
      this.timer = window.setInterval(this.sync, CHECK_INTERVAL_MS);
      window.addEventListener('scroll', this.sync, { capture: true, passive: true });
      window.addEventListener('resize', this.sync, { passive: true });
      document.addEventListener('fullscreenchange', this.sync);
      document.addEventListener('webkitfullscreenchange', this.sync);
    } else {
      this.stopWatching();
      if (!isFullscreen()) {
        this.overlay.remove();
        return;
      }
      this.dock.hidden = true;
      document.addEventListener('fullscreenchange', this.onExit);
      document.addEventListener('webkitfullscreenchange', this.onExit);
    }
  }

  private onExit = () => {
    if (isFullscreen()) return;
    this.unwatchExit();
    if (!this.visible) this.overlay.remove();
  };

  private unwatchExit() {
    document.removeEventListener('fullscreenchange', this.onExit);
    document.removeEventListener('webkitfullscreenchange', this.onExit);
  }

  private stopWatching() {
    clearInterval(this.timer);
    window.removeEventListener('scroll', this.sync, { capture: true });
    window.removeEventListener('resize', this.sync);
    document.removeEventListener('fullscreenchange', this.sync);
    document.removeEventListener('webkitfullscreenchange', this.sync);
  }

  private sync = () => {
    const fullscreen = isFullscreen();
    // Nothing is put back on the page while something is fullscreen.
    if (!fullscreen) {
      this.overlay.attach();
      if (this.staleWording) this.renderWording();
    }
    this.dock.hidden = fullscreen || this.coversVideo();
  };

  private coversVideo(): boolean {
    const top = Math.max(0, Math.min(this.settings.floatingButtonTop * innerHeight, innerHeight - BALL_SIZE));
    const onRight = this.settings.floatingButtonSide === 'right';
    const left = onRight ? window.innerWidth - BALL_SIZE : 0;
    const right = onRight ? window.innerWidth : BALL_SIZE;
    const overlaps = (root: Document | ShadowRoot) => {
      for (const video of root.querySelectorAll('video')) {
        const rect = video.getBoundingClientRect();
        if (rect.width < MIN_VIDEO_SIZE || rect.height < MIN_VIDEO_SIZE) continue;
        if (rect.right > left && rect.left < right && rect.bottom > top && rect.top < top + BALL_SIZE) return true;
      }
      return false;
    };
    if (overlaps(document)) return true;
    // Only inspect components under the dock. A full walk on every scroll
    // would be especially expensive in infinite feeds.
    const seen = new Set<ShadowRoot>();
    const x = left + BALL_SIZE / 2;
    const y = top + BALL_SIZE / 2;
    const covered = (root: Document | ShadowRoot): boolean => {
      for (const el of root.elementsFromPoint(x, y)) {
        const shadow = el.shadowRoot;
        if (!shadow || el.localName === OVERLAY_TAG || seen.has(shadow)) continue;
        seen.add(shadow);
        if (overlaps(shadow) || covered(shadow)) return true;
      }
      return false;
    };
    return covered(document);
  }

  private onPointerDown = (event: PointerEvent) => {
    if (!event.isTrusted) return;
    const startX = event.clientX;
    const startY = event.clientY;
    const startTop = this.dock.getBoundingClientRect().top;
    let dragged = false;
    let side: FloatingSide = this.settings.floatingButtonSide;
    this.ball.setPointerCapture(event.pointerId);
    const move = (e: PointerEvent) => {
      const offset = e.clientY - startY;
      if (!dragged && Math.abs(offset) < DRAG_THRESHOLD && Math.abs(e.clientX - startX) < DRAG_THRESHOLD) return;
      dragged = true;
      this.dock.classList.add('dragging');
      this.dock.style.top = `${Math.min(Math.max(0, startTop + offset), window.innerHeight - BALL_SIZE)}px`;
      side = e.clientX < window.innerWidth / 2 ? 'left' : 'right';
      this.dock.classList.toggle('left', side === 'left');
      this.dock.classList.toggle('right', side === 'right');
    };
    const end = () => {
      this.ball.removeEventListener('pointermove', move);
      this.ball.removeEventListener('pointerup', up);
      this.ball.removeEventListener('pointercancel', cancel);
      this.dock.classList.remove('dragging');
    };
    const up = (e: PointerEvent) => {
      if (!e.isTrusted || e.pointerId !== event.pointerId) return;
      end();
      if (!dragged) {
        this.actions.toggle();
        return;
      }
      const share = this.dock.getBoundingClientRect().top / window.innerHeight;
      void saveSettings({ floatingButtonTop: Math.round(share * 1000) / 1000, floatingButtonSide: side });
    };
    // The browser took the pointer away (a gesture, a lost capture): neither a click nor a move.
    const cancel = () => {
      end();
      this.apply();
    };
    this.ball.addEventListener('pointermove', move);
    this.ball.addEventListener('pointerup', up);
    this.ball.addEventListener('pointercancel', cancel);
  };
}
