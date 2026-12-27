import { browser } from 'wxt/browser';
import { defineContentScript } from '#imports';
import { pageAddress } from '@/lib/context-service';
import { allowedToSend, childAt, frameAllowed, frameAllowsRequest } from '@/content/dispatch';
import { FloatingButton } from '@/content/floating-button';
import { InputTranslator } from '@/content/input-translate';
import { deepActiveElement, isFullscreen, isFullscreenElsewhere, setFullscreenElsewhere } from '@/content/overlay';
import { PageTranslator } from '@/content/page-translator';
import { createPlayerBoundary } from '@/content/player-boundary';
import { ParagraphHotkey } from '@/content/paragraph-hotkey';
import { documentOptedOut } from '@/content/source-policy';
import { SelectionTranslator } from '@/content/selection';
import type { BackgroundRequest, ContentRequest, FrameInit, PageState, ReadingEntry } from '@/lib/messages';
import { resolveSettings, scopedPatch, startsByItself } from '@/lib/rules';
import { loadSettings, normalizeHost, onSettingsChanged, saveSettings } from '@/lib/settings';
import { scriptLanguage } from '@/lib/text-filter';

const INVALIDATION_CHECK_MS = 3000;
const SELECTION_SETTLE_MS = 150;
const LANGUAGE_SAMPLE_CHARS = 1000;
const FULLSCREEN_RECHECK_MS = 3000;

declare global {
  interface Window {
    /** Set while a live copy of this script runs here; an orphan from a reload reads as invalid. */
    __pureTranslateContext?: {
      readonly isValid: boolean;
      frameProgress?(): Promise<Pick<PageState, 'total' | 'done' | 'failed' | 'translated' | 'separate'> & { mismatch: boolean } | null>;
      readingEntries(): ReadingEntry[] | Promise<ReadingEntry[]>;
      locateReading(id: number): boolean | Promise<boolean>;
    };
  }
}

export default defineContentScript({
  matches: ['<all_urls>'],
  allFrames: true,
  // Mail clients often render a message in an about:blank or srcdoc frame.
  matchAboutBlank: true,
  runAt: 'document_idle',
  async main(ctx) {
    // The background may inject this script into tabs opened before install; never run twice.
    if (window.__pureTranslateContext?.isValid) return;
    const live: NonNullable<Window['__pureTranslateContext']> = {
      get isValid() { return ctx.isValid; },
      readingEntries: () => [], locateReading: () => false,
    };
    window.__pureTranslateContext = live;

    const isTop = window === window.top;
    // sendMessage throws outright, not just rejects, once the extension has been reloaded.
    const send = async (message: BackgroundRequest) => {
      try {
        return await browser.runtime.sendMessage(message);
      } catch {
        return undefined;
      }
    };
    // Before anything here asks for a translation: what the page before this one left queued goes.
    if (isTop) void send({ type: 'pageOpened' });
    // Frames follow the rules of the page they sit in.
    const frame = isTop ? undefined : ((await send({ type: 'frameInit' })) as FrameInit | undefined);
    let pageUrl = frame?.url || location.href;
    let stored = await loadSettings();
    if (ctx.isInvalid) return;
    const settings = resolveSettings(stored, pageUrl);

    // Where the players are on this page: one record for everything that writes to it.
    const guard = createPlayerBoundary();
    // Whether translation is on because the page's rules said so, not because the user asked.
    let autoStarted = false;
    // Declared ahead of the engine, whose state reports start and stop them.
    let watchdog: number | undefined;
    let selectionWatched = false;
    const applySettings = (effective = resolveSettings(stored, pageUrl)) => {
      translator.updateSettings(effective);
      selection.updateSettings(effective);
      input.updateSettings(effective);
      hotkey.updateSettings(effective);
      floating?.updateSettings(effective);
      followSelection();
    };
    const translator = new PageTranslator(
      settings,
      isTop,
      (state) => {
        // restore() also reports state during teardown. Querying focus
        // through chrome.dom then would throw before the old UI is removed.
        if (ctx.isInvalid) return;
        floating?.setState(state);
        if (isTop) void send({ type: 'stateChanged', state });
        // A translation may have appeared under a selection that itself did not change.
        if (ownsFocus()) reportSelection(false);
        followSelection();
        keepWatch();
      },
      () => {
        // A site that swaps pages without loading keeps this script; the new address may fall
        // under other rules. A frame also rechecks the tab address before dispatch.
        if (!isTop) return;
        pageUrl = location.href;
        applyNavigation(resolveSettings(stored, pageUrl));
      },
      guard,
      () => autoStarted || !isTop,
      () => { if (ctx.isValid) void send({ type: 'frameScopeChanged' }); },
    );
    // An embedding page can hide or revoke an iframe after all requests
    // have finished. Check the entire current chain, even for a cached list.
    const permitted = async () => {
      if (!ctx.isValid || !translator.translating || isFullscreen()) return false;
      const page = translator.pageRequested;
      return await frameAllowed(!page, page) && ctx.isValid && translator.translating &&
        translator.pageRequested === page && !isFullscreen();
    };
    if (!isTop) live.frameProgress = async () => {
      if (!await permitted()) return null;
      const { total, done, failed, separate, numericWarning } = translator.popupState();
      // Only send counts and the warning category, never a response or page text.
      return { total, done, failed, separate, translated: translator.countShown(), mismatch: !!numericWarning };
    };
    live.readingEntries = () => isTop ? translator.readingEntries() :
      permitted().then(ok => ok ? translator.readingEntries() : []);
    live.locateReading = (id) => isTop ? translator.locateReading(id) :
      permitted().then(ok => ok && translator.locateReading(id));
    // Idle subframes have no periodic watchdog. A stale content script
    // must tear itself down before its first user interaction, not consume
    // a shortcut or mount a dead card after an update or disable.
    const checkRuntime = () => { void ctx.isInvalid; };
    for (const type of ['mousedown', 'mouseup', 'keydown', 'keyup', 'contextmenu']) {
      window.addEventListener(type, checkRuntime, { capture: true, passive: true, signal: ctx.signal });
    }
    const selection = new SelectionTranslator(settings, guard, translator);
    const input = new InputTranslator(settings, translator);
    const hotkey = new ParagraphHotkey(settings, translator);
    const floating = isTop
      ? new FloatingButton(settings, {
          toggle: () => {
            autoStarted = false;
            translator.setActive(!translator.active);
          },
          setMode: (displayMode) => void saveSettings(scopedPatch(stored, pageUrl, { displayMode })),
          retry: (engine, failureSet) => translator.retryFailed(engine, failureSet),
          openSettings: () => void send({ type: 'openOptions' }),
          hideOnSite: () =>
            void saveSettings({ floatingHiddenSites: [...stored.floatingHiddenSites, normalizeHost(location.hostname)] }),
        })
      : null;

    // The menu says what a click would do, so it hears when the selection lands on a translation.
    // The whole browser has one menu: only the frame holding the focus speaks for it, and it
    // speaks again each time the focus comes back, since another tab or frame spoke meanwhile.
    let selectionTimer: number | undefined;
    let selectionTranslated = false;
    const reportSelection = (again: boolean) => {
      const range = translator.translating ? selection.pageRange() : null;
      const translated = !!range && translator.rangeIsTranslated(range);
      if (!again && translated === selectionTranslated) return;
      selectionTranslated = translated;
      void send({ type: 'selectionState', translated });
    };
    const onSelectionChange = () => {
      clearTimeout(selectionTimer);
      selectionTimer = window.setTimeout(() => {
        if (ctx.isValid && ownsFocus()) reportSelection(false);
      }, SELECTION_SETTLE_MS);
    };
    const onFocus = () => {
      if (ctx.isValid && ownsFocus()) reportSelection(true);
    };
    // Only while the menu has the item and something on the page may show a translation is
    // there anything to say about a selection; otherwise its every change goes unheard.
    function followSelection() {
      const wanted = resolveSettings(stored, pageUrl).contextMenu.selection && translator.translating;
      if (wanted === selectionWatched) return;
      selectionWatched = wanted;
      const method = wanted ? 'addEventListener' : 'removeEventListener';
      document[method]('selectionchange', onSelectionChange);
      window[method]('focus', onFocus);
      document[method]('visibilitychange', onFocus);
      // Back to what the item says when nothing is translated.
      if (!wanted && selectionTranslated && ownsFocus()) reportSelection(false);
    }

    // Nothing changes anywhere in the tab while something in it is fullscreen. A document only
    // sees fullscreen elements of its own, so the top frame, which always has one then, tells
    // the background, and the frames hear it from there.
    const onFullscreen = () => void send({ type: 'fullscreenChanged', on: isFullscreen() });
    if (isTop) {
      document.addEventListener('fullscreenchange', onFullscreen);
      document.addEventListener('webkitfullscreenchange', onFullscreen);
    }
    let fullscreenCheck: number | undefined;
    // Counts what was heard about fullscreen, so an answer asked for earlier never undoes newer word.
    let fullscreenWord = 0;
    const followFullscreen = (on: boolean) => {
      fullscreenWord++;
      setFullscreenElsewhere(on);
      clearInterval(fullscreenCheck);
      fullscreenCheck = undefined;
      if (!on) {
        translator.leftFullscreen();
        selection.leftFullscreen();
        return;
      }
      translator.enteredFullscreen();
      selection.closeAll();
      input.cancel();
      // The word that it ended may get lost; asking now and then beats staying frozen for good.
      fullscreenCheck = window.setInterval(() => void askFullscreen(), FULLSCREEN_RECHECK_MS);
    };
    /** Asks the top frame, through the background, whether something in the tab is fullscreen now. */
    const askFullscreen = async () => {
      const word = fullscreenWord;
      const now = (await send({ type: 'frameInit' })) as FrameInit | undefined;
      // No answer is not a no; and anything heard since the question was asked is newer than its answer.
      if (now && word === fullscreenWord && now.fullscreen !== isFullscreenElsewhere()) followFullscreen(now.fullscreen);
      return now;
    };
    if (frame?.fullscreen) followFullscreen(true);

    let languageKnown = false;
    let languageAsked: Promise<string> | null = null;
    const knowLanguage = () =>
      (languageAsked ??= detectPageLanguage().then((language) => {
        translator.setLanguage(language);
        languageKnown = true;
        return language;
      }));

    // The page translator follows navigation while running. Selection and
    // input translation can also be the only active features on a SPA.
    const refreshAddress = (address: string | undefined) => {
      if (!address || address === pageUrl) return;
      pageUrl = address;
      applySettings();
    };
    function applyNavigation(current: ReturnType<typeof resolveSettings>) {
      // Withdraw automatic permission before any settings change or child
      // rescan can start work on the new route. Leave manual sessions alone.
      if (autoStarted && current.autoAction === 'never') {
        autoStarted = false;
        translator.setActive(false);
      }
      applySettings(current);
      if (window.length) void send({ type: 'frameScopeChanged' });
    }
    const onIdleNavigation = () => {
      if (!ctx.isValid || pageUrl === location.href) return;
      if (!translator.translating) {
        refreshAddress(location.href);
        if (window.length) void send({ type: 'frameScopeChanged' });
        return;
      }
      // A section jump need not restart reading a page, but it can enter
      // an excluded route. The reading cache deliberately ignores anchors.
      if (pageAddress(pageUrl) !== pageAddress(location.href)) return;
      const previous = resolveSettings(stored, pageUrl);
      pageUrl = location.href;
      const current = resolveSettings(stored, pageUrl);
      if (previous.rule === current.rule) return;
      applyNavigation(current);
    };
    const navigation = isTop ? (window as unknown as { navigation?: EventTarget }).navigation : undefined;
    navigation?.addEventListener('navigatesuccess', onIdleNavigation);
    if (isTop) {
      window.addEventListener('popstate', onIdleNavigation);
      window.addEventListener('hashchange', onIdleNavigation);
    }

    // Check the embedder before scanning or mounting even a waiting mark.
    // A later stop wins over an outstanding parent response.
    let frameRun = 0;
    let frameRequested = false;
    const startFrame = async () => {
      frameRequested = true;
      const run = ++frameRun;
      if (isTinyFrame() || documentOptedOut()) {
        if (ctx.isValid) translator.setActive(false);
        return;
      }
      const allowed = await frameAllowed(false, true);
      if (run === frameRun && ctx.isValid) translator.setActive(allowed);
    };

    const translateSelection = async () => {
      if (!isTop && !await frameAllowed(true)) return;
      const range = selection.pageRange();
      // Fields and text with no paragraph to sit in still get an answer, in the card.
      if (range && (await translator.translateRange(range, (source, answer, valid) => selection.previewParagraph(source, answer, valid)))) onSelectionChange();
      else selection.translateCurrent();
    };

    const listener = (raw: unknown, _sender: unknown, sendResponse: (response: unknown) => void) => {
      const message = raw as ContentRequest;
      switch (message.type) {
        case 'checkChild': {
          const child = childAt(message.path);
          if (!child) return false;
          // This is also consulted just before queued calls and retries.
          // A frame may still be waiting for the top page's stop message.
          if (isTop && message.page && (!translator.pageRequested ||
              (autoStarted && resolveSettings(stored, location.href).autoAction === 'never'))) {
            sendResponse(false);
            return false;
          }
          refreshAddress(isTop ? location.href : message.topUrl);
          sendResponse(ctx.isValid && translator.allowsFrame(child, message.explicit));
          return false;
        }
        case 'frameScopeChanged':
          // The parent may receive storage changes after a cross-site child.
          // Never reactivate a tab that the user has since stopped.
          if (!isTop) {
            // An allowed frame may contain newly excluded text even
            // without another request to refresh its local policy.
            if (message.topUrl && message.topUrl !== pageUrl) {
              if (resolveSettings(stored, pageUrl).rule !== resolveSettings(stored, message.topUrl).rule) {
                translator.setActive(false);
                selection.closeAll();
                input.cancel();
              }
              refreshAddress(message.topUrl);
            }
            if (frameRequested) void startFrame();
          }
          return false;
        case 'checkDispatch':
          if (!isTop) {
            void frameAllowsRequest(message.id).then(ok => {
              if (ok === undefined || !ctx.isValid) return sendResponse(false);
              refreshAddress(message.topUrl);
              if (!ok) translator.restore();
              sendResponse(ok && allowedToSend(message.id));
            });
            return true;
          }
          onIdleNavigation();
          sendResponse(ctx.isValid && allowedToSend(message.id));
          return false;
        case 'getState':
          // Only the top frame speaks for the tab.
          if (!isTop) return false;
          // The page's language is only told when someone asks to see it.
          if (message.withLanguage && !languageKnown) {
            void knowLanguage().then(() => sendResponse(translator.popupState()));
            return true;
          }
          sendResponse(message.withLanguage ? translator.popupState() : translator.state);
          return false;
        case 'setState':
          if (isTop && message.framesOnly) return false;
          if (!isTop && message.active) {
            void startFrame();
            return false;
          }
          frameRequested = false;
          frameRun++;
          // A change asked for from outside is the user's.
          if (message.active !== translator.state.active) autoStarted = false;
          translator.setActive(message.active);
          sendResponse(true);
          return false;
        case 'restore':
          frameRequested = false;
          frameRun++;
          translator.restore();
          sendResponse(true);
          return false;
        case 'retryFailed':
          if (message.engine === undefined) {
            if (isTop) translator.retryFailed();
            else if (translator.state.failed) void permitted().then(ok => { if (ok) translator.retryFailed(); });
          } else if (isTop && message.failureSet) translator.retryFailed(message.engine, message.failureSet);
          if (isTop) sendResponse(true);
          return false;
        case 'setFullscreen':
          if (!isTop) followFullscreen(message.on);
          return false;
        case 'reportSelection':
          // With the focus outside the page (the address bar, say) the top frame answers.
          if (ownsFocus() || (isTop && !document.hasFocus())) reportSelection(true);
          return false;
        case 'translateSelection':
          // The shortcut reaches every frame; only the one holding the focus has the user's selection.
          if (message.fromMenu || ownsFocus()) void translateSelection();
          return false;
        case 'translateImage':
          selection.translateImage(message.src);
          return false;
      }
    };
    browser.runtime.onMessage.addListener(listener);
    // The first frameInit can predate the top script. A start broadcast
    // during setup would then be lost. Reuse the post-listener check, but
    // never override a newer start, restore or stop received here.
    if (!isTop) void askFullscreen().then(now => {
      if (ctx.isValid && !frameRun && now?.active) void startFrame();
    });
    const stopWatchingSettings = onSettingsChanged((next) => {
      const checkFrames = frameRequested || (isTop && translator.active && window.length > 0);
      const prev = checkFrames ? resolveSettings(stored, pageUrl) : undefined;
      stored = next;
      const current = resolveSettings(stored, pageUrl);
      const changed = prev && (prev.range !== current.range || prev.include !== current.include || prev.exclude !== current.exclude);
      // Updating an active translator normally restarts it synchronously.
      // Wait for the embedder's permission before even adding a placeholder.
      if (changed && !isTop) translator.setActive(false);
      applySettings(current);
      if (!changed) return;
      if (isTop) void send({ type: 'frameScopeChanged' });
      else void startFrame();
    });

    // Reading isInvalid notices a reloaded or removed extension, so no dead buttons stay behind.
    // The top frame looks always, as the floating button may be there; a frame only while it
    // shows something of ours, which is rare for the many ad and widget frames of a page.
    function keepWatch() {
      const wanted = isTop || translator.translating;
      if (wanted && watchdog === undefined) watchdog = window.setInterval(() => void ctx.isInvalid, INVALIDATION_CHECK_MS);
      else if (!wanted && watchdog !== undefined) {
        clearInterval(watchdog);
        watchdog = undefined;
      }
    }
    keepWatch();

    ctx.onInvalidated(() => {
      clearInterval(watchdog);
      navigation?.removeEventListener('navigatesuccess', onIdleNavigation);
      if (isTop) {
        window.removeEventListener('popstate', onIdleNavigation);
        window.removeEventListener('hashchange', onIdleNavigation);
      }
      // The page comes first: extension APIs may already be gone at this point.
      clearTimeout(selectionTimer);
      selectionWatched = false;
      document.removeEventListener('selectionchange', onSelectionChange);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onFocus);
      document.removeEventListener('fullscreenchange', onFullscreen);
      document.removeEventListener('webkitfullscreenchange', onFullscreen);
      // No word from the top frame will reach this script any more.
      clearInterval(fullscreenCheck);
      setFullscreenElsewhere(false);
      // Paragraphs translated by themselves go too: nothing of ours may outlive the script.
      translator.restore();
      selection.destroy();
      input.destroy();
      hotkey.destroy();
      floating?.destroy();
      if (window.__pureTranslateContext === live) window.__pureTranslateContext = undefined;
      try {
        browser.runtime.onMessage.removeListener(listener);
        stopWatchingSettings();
      } catch {
        // Already torn down with the extension context.
      }
    });

    followSelection();
    if (isTop) {
      // The page's language is only worked out where a rule depends on it; the popup asks for it otherwise.
      const language = settings.autoAction === 'language' && settings.autoLangs.length > 0 ? await knowLanguage() : '';
      // Telling the page's language took a moment; a translation the user started meanwhile stays theirs.
      if (ctx.isValid && startsByItself(settings, language) && !translator.state.active && !documentOptedOut() &&
          resolveSettings(stored, location.href).autoAction !== 'never') {
        autoStarted = true;
        translator.setActive(true);
      }
    } else if (frame?.active && !frameRun) {
      void startFrame();
    }
  },
});

/** The page's language: the detector's reading of its text, else what the page declares. */
async function detectPageLanguage(): Promise<string> {
  const declared = document.documentElement.lang.toLowerCase();
  const sample = (document.querySelector('main, article') ?? document.body)?.textContent?.trim().slice(0, LANGUAGE_SAMPLE_CHARS);
  if (!sample) return declared;
  // Chinese, Japanese and Korean show in the script; the detector can name a language that is
  // nowhere on a page of short labels and numbers.
  const byScript = scriptLanguage(sample);
  const stated = declared.split('-')[0];
  // Japanese can run on for a while without kana; a page that says it is Japanese is believed.
  if (byScript) return stated === byScript || (byScript === 'zh' && stated === 'ja') ? declared : byScript;
  try {
    const result = await browser.i18n.detectLanguage(sample);
    const top = result.languages[0];
    return result.isReliable && top ? top.language.toLowerCase() : declared;
  } catch {
    return declared;
  }
}

/**
 * Whether this document itself has the keyboard. While a frame inside it has the focus, the
 * outer document reports focus as well, with that frame as its active element.
 */
function ownsFocus(): boolean {
  if (!document.hasFocus()) return false;
  const active = deepActiveElement();
  return !(active instanceof HTMLIFrameElement || active instanceof HTMLFrameElement);
}

/** Ad slots and tracking frames are not worth translating. */
function isTinyFrame(): boolean {
  return window.innerWidth < 200 || window.innerHeight < 100;
}
