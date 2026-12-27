import { browser } from 'wxt/browser';
import { defineBackground } from '#imports';
import { pageAddress } from '@/lib/context-service';
import {
  IDLE_PAGE_STATE,
  NO_USAGE,
  type BackgroundRequest,
  type ContentRequest,
  type FrameInit,
  type ImageResponse,
  type ModelsResponse,
  type PageState,
  type TabState,
  type TestResponse,
  type TranslateResponse,
  type Usage,
  type UsageReportResponse,
} from '@/lib/messages';
import { t, type Text } from '@/lib/i18n';
import { resolveSettings, scopedPatch } from '@/lib/rules';
import { canonicalJson, loadSettings, onSettingsChanged, saveSettings, setSettingsWriter, stripSecrets, type Settings } from '@/lib/settings';
import { imageTranslationOn } from '@/lib/router';
import { fullSettings, initializeInstall, keepEarlierDefaults, moveSecretsOut, replaceAll, saveFromAnywhere, takeBackup } from '@/lib/settings-store';
import { TranslationService } from '@/lib/translation-service';
import { publicError } from '@/lib/providers/types';

const MENU_TOGGLE = 'pure-translate-toggle';
const MENU_DISPLAY = 'pure-translate-display';
const MENU_SELECTION = 'pure-translate-selection';
const MENU_IMAGE = 'pure-translate-image';
// Everywhere a right-click lands on page content, frames included. 'page' never matches on a
// selection, so a selection offers only its own item and Chrome shows it without a submenu.
// The same goes for an image while it has an item of its own.
const PAGE_CONTEXTS = ['page', 'link', 'image'] as const;
const INJECTION_SETTLE_ATTEMPTS = 10;
const INJECTION_SETTLE_MS = 100;

// A worker just woken has yet to read which language it speaks.
let languageRead: Promise<unknown> = Promise.resolve();

export default defineBackground(() => {
  // Every settings write in the extension ends up here, one after another.
  setSettingsWriter({ save: saveFromAnywhere, replace: replaceAll });
  void moveSecretsOut();
  const service = new TranslationService();
  languageRead = loadSettings().catch(() => undefined);

  browser.runtime.onInstalled.addListener(async ({ reason, previousVersion }) => {
    if (reason === 'install') await initializeInstall();
    if (reason === 'update' && previousVersion) await keepEarlierDefaults(previousVersion);
    await rebuildMenus();
    await injectIntoOpenTabs();
    await syncMenus();
  });
  browser.runtime.onStartup.addListener(async () => {
    await rebuildMenus();
    await syncMenus();
  });

  // Empty again whenever the worker has slept, so the first change after that rebuilds the menus.
  // A rebuild starts from the default wording, which is why the tab in front is asked right after.
  let menuConfig = '';
  onSettingsChanged((settings) => {
    const next = canonicalJson([settings.contextMenu, settings.uiLanguage, imageTranslationOn(settings)]);
    if (next === menuConfig) return;
    menuConfig = next;
    void rebuildMenus().then(() => syncMenus());
  });

  browser.contextMenus.onClicked.addListener((info, tab) => {
    if (tab?.id === undefined) return;
    if (info.menuItemId === MENU_TOGGLE) void toggleTab(tab.id);
    else if (info.menuItemId === MENU_DISPLAY) void switchDisplay(tab.id);
    else if (info.menuItemId === MENU_SELECTION) {
      void sendToReadyTab(tab.id, { type: 'translateSelection', fromMenu: true }, info.frameId);
    } else if (info.menuItemId === MENU_IMAGE && info.srcUrl) {
      void sendToReadyTab(tab.id, { type: 'translateImage', src: info.srcUrl }, info.frameId);
    }
  });

  // The menu says what a click would do, so it follows the tab in front, in whichever window that is.
  browser.tabs.onActivated.addListener(({ tabId }) => void syncMenus(tabId));
  browser.windows.onFocusChanged.addListener((windowId) => {
    if (windowId !== browser.windows.WINDOW_ID_NONE) void syncMenus();
  });
  browser.tabs.onRemoved.addListener((tabId) => {
    knownActive.delete(tabId);
    // Nobody is left to show the answers to.
    callOff(tabId);
    pageLoads.delete(tabId);
    void forgetUsage(tabId);
  });
  browser.tabs.onUpdated.addListener(async (tabId, change, tab) => {
    if (change.url) {
      for (const entry of pendingByTab.get(tabId) ?? []) if (entry.frameId) entry.topUrl = change.url;
    }
    if (change.status === 'complete' && tab.active) await syncMenus(tabId);
  });

  browser.commands.onCommand.addListener(async (command, tab) => {
    const tabId = tab?.id ?? (await browser.tabs.query({ active: true, currentWindow: true }))[0]?.id;
    if (tabId === undefined) return;
    if (command === 'toggle-translation') void toggleTab(tabId);
    else if (command === 'cycle-display') void switchDisplay(tabId);
    else if (command === 'translate-selection') void sendToReadyTab(tabId, { type: 'translateSelection' });
  });

  browser.runtime.onMessage.addListener((raw, sender, sendResponse) => {
    const message = raw as BackgroundRequest;
    const tabId = sender.tab?.id;
    // Requests need the credentials, which only this side holds.
    const effective = async () => resolveSettings(await fullSettings(), sender.tab?.url ?? '');
    // The extension's own pages, as opposed to the script in a web page.
    const trusted = sender.id === browser.runtime.id && (sender.url ?? '').startsWith(browser.runtime.getURL('/'));
    const detail = (error: Error) => trusted ? error.message : publicError(error);
    switch (message.type) {
      case 'translate': {
        const { texts, type: _type, cachedOnly, job, recheck, permit, ...options } = message;
        // Taken in at once, before anything is awaited: a call-off sent right after this request
        // must find it.
        const pending = track(sender, job, permit ?? '');
        effective()
          .then(async (settings): Promise<TranslateResponse> => {
            if (options.partial) {
              const { translations, errors, temporary } = await service.translateSome(texts, settings, options, pending.control);
              return { ok: true, translations, temporary, errors: errors.some(Boolean) ? errors.map((error) => error ? detail(error) : '') : undefined };
            }
            if (!cachedOnly) return { ok: true, translations: await service.translate(texts, settings, options, pending.control) };
            const known = await service.lookup(texts, settings, options);
            if (!recheck) service.countReused(options.scene, new Set(texts.filter((_text, i) => known[i] !== null)).size, pending.control);
            return { ok: true, translations: known.map((value) => value ?? ''), known: known.map((value) => value !== null) };
          })
          .then(sendResponse, (error: Error) => sendResponse({ ok: false, error: detail(error) } satisfies TranslateResponse))
          .finally(pending.done);
        return true;
      }
      case 'translateImage': {
        const pending = track(sender, message.job, message.permit ?? '');
        // An old card can name its own model. Recheck the image switch even
        // while the originating document is waiting for its settings update.
        const control = {
          ...pending.control,
          validate: async () => {
            const [allowed, latest] = await Promise.all([pending.control.validate?.(), loadSettings()]);
            return allowed === true && !!latest.imageEngine;
          },
        };
        effective()
          .then((settings) => service.translateImage(message.src, settings, { targetLang: message.targetLang, engine: message.engine }, control))
          .then(
            (text) => sendResponse({ ok: true, text } satisfies ImageResponse),
            (error: Error) => sendResponse({ ok: false, error: detail(error) } satisfies ImageResponse),
          )
          .finally(pending.done);
        return true;
      }
      case 'prepareContext': {
        const pending = track(sender, message.job, message.permit ?? '');
        effective()
          .then((settings) => service.prepareContext(message.sample, settings, message.read, pending.control))
          .then(sendResponse, (error: Error) => sendResponse({ status: 'failed', error: detail(error) }))
          .finally(pending.done);
        return true;
      }
      case 'cancelRequests':
        if (tabId !== undefined) callOff(tabId, (entry) => entry.frameId === sender.frameId && entry.documentId === sender.documentId && entry.job === message.job);
        return false;
      case 'pageOpened':
        // A page loaded in the tab: whatever the page before it asked for is not wanted any more.
        if (tabId !== undefined && sender.frameId === 0) {
          const load = (pageLoads.get(tabId) ?? 0) + 1;
          pageLoads.set(tabId, load);
          void forgetUsage(tabId);
          void callOffLeftBehind(tabId, sender.documentId, load);
        }
        return false;
      case 'frameScope': {
        if (tabId === undefined || !sender.frameId || !message.path.length) return false;
        // Each direct parent can inspect its iframe, even for a different origin.
        // Only the addressed parent answers. No page text travels on this channel.
        const checks = message.path.map((_, index) => sendToTab(tabId, {
          type: 'checkChild', path: message.path.slice(0, index + 1), topUrl: sender.tab?.url,
          explicit: message.explicit, page: message.page,
        }, index === 0 ? 0 : undefined));
        Promise.all(checks).then(answers => sendResponse(answers.every(answer => answer === true)), () => sendResponse(false));
        return true;
      }
      case 'frameScopeChanged':
        // An intermediate frame can also withdraw access. This asks only for
        // another check of every parent, never grants permission by itself.
        if (tabId !== undefined && sender.frameId !== undefined) {
          void sendToTab(tabId, { type: 'frameScopeChanged', topUrl: sender.tab?.url }).catch(() => undefined);
        }
        return false;
      case 'frameInit':
        if (tabId === undefined) return false;
        getTabState(tabId).then((state) =>
          sendResponse({ active: state.active, url: sender.tab?.url ?? '', fullscreen: state.fullscreen } satisfies FrameInit),
        );
        return true;
      case 'fullscreenChanged':
        // A frame cannot see a fullscreen outside its own document; the top frame speaks for the tab.
        if (tabId === undefined || sender.frameId !== 0) return false;
        void sendToTab(tabId, { type: 'setFullscreen', on: message.on }).catch(() => undefined);
        return false;
      case 'selectionState':
        // Only the frame holding the focus reports, so this is the selection a right-click would
        // act on; a late word from a tab that has gone to the back is not.
        if (tabId !== undefined) void frontTabId().then((front) => (front === tabId ? setSelectionMenu(message.translated) : undefined));
        return false;
      case 'stateChanged':
        if (tabId === undefined || sender.frameId !== 0) return false;
        void onPageState(tabId, message.state);
        return false;
      case 'openOptions':
        void browser.runtime.openOptionsPage();
        return false;
      case 'saveSettings':
        saveFromAnywhere(message.patch, trusted).then(
          (settings) => sendResponse(trusted && message.withSecrets ? settings : stripSecrets(settings)),
          () => sendResponse(undefined),
        );
        return true;
      case 'getFullSettings':
        if (!trusted) return false;
        fullSettings().then(sendResponse, () => sendResponse(undefined));
        return true;
      case 'replaceSettings':
        // A backup or the defaults: from the settings page only.
        if (!trusted) return false;
        replaceAll(message.settings).then(sendResponse, () => sendResponse(undefined));
        return true;
      case 'takeBackup':
        // It can carry API keys: to the settings page only.
        if (!trusted) return false;
        takeBackup(message.includeKeys).then(sendResponse, () => sendResponse(undefined));
        return true;
      case 'getTabState':
        if (!trusted) return false;
        popupState(message.tabId).then(sendResponse);
        return true;
      case 'setTabState':
        if (!trusted) return false;
        sendToReadyTab(message.tabId, { type: 'setState', active: message.active })
          .then(() => popupState(message.tabId))
          .then(sendResponse);
        return true;
      case 'restoreTab':
        if (!trusted) return false;
        sendToTab(message.tabId, { type: 'restore' })
          .catch(() => undefined)
          .then(() => popupState(message.tabId))
          .then(sendResponse);
        return true;
      case 'retryFailed':
        if (!trusted) return false;
        // The popup counts failures in the top document. A temporary
        // provider choice must not reach additional, unlisted frames.
        sendToTab(message.tabId, {
          type: 'retryFailed', engine: message.engine, failureSet: message.failureSet,
        }, message.engine === undefined ? undefined : 0).then(sendResponse, () => sendResponse(false));
        return true;
      case 'testEngine':
        if (!trusted) return false;
        fullSettings()
          .then((settings) => service.test(message.ref, resolveSettings(settings, '')))
          .then(
            (result) => sendResponse({ ok: true, ...result } satisfies TestResponse),
            (error: Error) => sendResponse({ ok: false, error: error.message } satisfies TestResponse),
          );
        return true;
      case 'listModels':
        if (!trusted) return false;
        fullSettings()
          .then((settings) => {
            const provider = settings.providers.find((item) => item.id === message.providerId);
            if (!provider) throw new Error(t('找不到这个提供商'));
            return service.models(provider);
          })
          .then(
            (models) => sendResponse({ ok: true, models } satisfies ModelsResponse),
            (error: Error) => sendResponse({ ok: false, error: error.message } satisfies ModelsResponse),
          );
        return true;
      case 'cacheStats':
        if (!trusted) return false;
        service.cacheStats().then(sendResponse);
        return true;
      case 'usageReport':
        if (!trusted) return false;
        service.usage.since(message.since).then(
          (rows) => sendResponse({ ok: true, rows } satisfies UsageReportResponse),
          (error: Error) => sendResponse({ ok: false, error: error.message } satisfies UsageReportResponse),
        );
        return true;
      case 'clearUsage':
        if (!trusted) return false;
        service.usage.clear().then(
          () => sendResponse({ ok: true, rows: [] } satisfies UsageReportResponse),
          (error: Error) => sendResponse({ ok: false, error: error.message } satisfies UsageReportResponse),
        );
        return true;
      case 'clearCache':
        if (!trusted) return false;
        service.clearCache().then(
          () => sendResponse({ ok: true, translations: [] } satisfies TranslateResponse),
          (error: Error) => sendResponse({ ok: false, error: error.message } satisfies TranslateResponse),
        );
        return true;
    }
    return false;
  });
});

interface Pending {
  frameId: number | undefined;
  documentId: string | undefined;
  topUrl?: string;
  job: string | undefined;
  controller: AbortController;
  /** The page load of the tab it belongs to: what an earlier page asked for counts nothing on a later one. */
  load: number;
}

/** Requests not answered yet, by tab, so the ones not sent yet can be called off. */
const pendingByTab = new Map<number, Set<Pending>>();
/** Page loads in each tab so far. */
const pageLoads = new Map<number, number>();

function track(sender: { tab?: { id?: number; url?: string }; frameId?: number; documentId?: string }, job: string | undefined, permit?: string) {
  const controller = new AbortController();
  const tabId = sender.tab?.id;
  if (tabId === undefined) return { control: { signal: controller.signal }, done: () => undefined };
  const address = pageAddress(sender.tab?.url ?? '');
  const entry: Pending = {
    frameId: sender.frameId, documentId: sender.documentId, topUrl: sender.frameId ? sender.tab?.url : undefined,
    job, controller, load: pageLoads.get(tabId) ?? 0,
  };
  const count = (delta: Partial<Usage>) => {
    if (entry.load === (pageLoads.get(tabId) ?? 0)) countUsage(tabId, address, delta);
  };
  const meter = {
    request: () => count({ requests: 1 }),
    read: () => count({ reads: 1 }),
    reused: (n: number) => n > 0 && count({ reused: n }),
  };
  let entries = pendingByTab.get(tabId);
  if (!entries) {
    entries = new Set();
    pendingByTab.set(tabId, entries);
  }
  entries.add(entry);
  // A recycled frame id must not authorize a request of its previous document.
  const validate = permit === undefined ? undefined : async () => {
    if (!permit || controller.signal.aborted) return false;
    const target = sender.documentId ? { documentId: sender.documentId } : { frameId: sender.frameId };
    const message: ContentRequest = { type: 'checkDispatch', id: permit, topUrl: entry.topUrl };
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        browser.tabs.sendMessage(tabId, message, target),
        new Promise<false>(resolve => { timeout = setTimeout(() => resolve(false), 5000); }),
      ]) === true;
    } catch {
      return false;
    } finally {
      clearTimeout(timeout);
    }
  };
  return {
    control: { signal: controller.signal, meter, validate },
    done: () => {
      entries.delete(entry);
      if (entries.size === 0 && pendingByTab.get(tabId) === entries) pendingByTab.delete(tabId);
    },
  };
}

/** Requests of a tab that have not gone out yet are not sent; the ones under way finish into the cache. */
function callOff(tabId: number, which: (entry: Pending) => boolean = () => true): void {
  for (const entry of pendingByTab.get(tabId) ?? []) if (which(entry)) entry.controller.abort();
}

/**
 * A page loaded in the tab: what the documents no longer in it asked for goes. A frame of the
 * new page may have asked before its top frame got going; that frame is still there, and its
 * requests stay and count for this page.
 */
async function callOffLeftBehind(tabId: number, top: string | undefined, load: number): Promise<void> {
  const entries: Pending[] = [];
  for (const entry of pendingByTab.get(tabId) ?? []) {
    if (top && entry.documentId === top) continue;
    // The page before, itself: certainly gone.
    if (entry.frameId === 0 || !entry.documentId) entry.controller.abort();
    else entries.push(entry);
  }
  const frames = [...new Set(entries.map((entry) => entry.documentId!))];
  const present = new Set<string>();
  await Promise.all(
    frames.map(async (documentId) => {
      try {
        await browser.scripting.executeScript({ target: { tabId, documentIds: [documentId] }, func: () => true });
        present.add(documentId);
      } catch {
        // Gone with the page before.
      }
    }),
  );
  for (const entry of entries) {
    if (entry.documentId && present.has(entry.documentId)) entry.load = load;
    else entry.controller.abort();
  }
}

interface PageUsage extends Usage {
  /** The page counted: a site that swaps pages without loading starts a new count on each. */
  address: string;
}

const USAGE_KEY = (tabId: number) => `usage:${tabId}`;
const USAGE_FLUSH_MS = 400;
/** Counts not written yet, by tab. Kept in session storage, as the worker may sleep at any time. */
const unwritten = new Map<number, Map<string, PageUsage>>();
let usageTimer: ReturnType<typeof setTimeout> | undefined;
let usageWriting: Promise<void> = Promise.resolve();

function countUsage(tabId: number, address: string, delta: Partial<Usage>): void {
  let pages = unwritten.get(tabId);
  if (!pages) {
    pages = new Map();
    unwritten.set(tabId, pages);
  }
  // Kept apart by page: a late count from the page before never takes the place of this one's.
  let entry = pages.get(address);
  if (!entry) {
    entry = { ...NO_USAGE, address };
    pages.set(address, entry);
  }
  entry.requests += delta.requests ?? 0;
  entry.reads += delta.reads ?? 0;
  entry.reused += delta.reused ?? 0;
  usageTimer ??= setTimeout(() => void flushUsage(), USAGE_FLUSH_MS);
}

/** Adds what was counted to what is stored, one write after another. */
function flushUsage(): Promise<void> {
  clearTimeout(usageTimer);
  usageTimer = undefined;
  const counted = [...unwritten];
  unwritten.clear();
  usageWriting = usageWriting.then(async () => {
    for (const [tabId, pages] of counted) {
      // Only the page the tab shows now is counted; what came late from one it left is not.
      const tab = await browser.tabs.get(tabId).catch(() => undefined);
      const delta = tab ? pages.get(pageAddress(tab.url ?? '')) : undefined;
      if (!delta) continue;
      const key = USAGE_KEY(tabId);
      const stored = (await browser.storage.session.get(key))[key] as PageUsage | undefined;
      const base = stored?.address === delta.address ? stored : { ...NO_USAGE, address: delta.address };
      await browser.storage.session.set({
        [key]: { address: delta.address, requests: base.requests + delta.requests, reads: base.reads + delta.reads, reused: base.reused + delta.reused },
      });
    }
  }).catch(() => undefined);
  return usageWriting;
}

/** Starts the count of a tab afresh; what was counted before and not written yet goes too. */
async function forgetUsage(tabId: number): Promise<void> {
  unwritten.delete(tabId);
  usageWriting = usageWriting.then(() => browser.storage.session.remove(USAGE_KEY(tabId))).catch(() => undefined);
  await usageWriting;
}

/** What the page now showing in the tab has cost; a page the count is not about has cost nothing yet. */
async function usageOf(tabId: number): Promise<Usage> {
  await flushUsage();
  const tab = await browser.tabs.get(tabId).catch(() => undefined);
  const stored = (await browser.storage.session.get(USAGE_KEY(tabId)).catch((): Record<string, unknown> => ({})))[USAGE_KEY(tabId)] as PageUsage | undefined;
  if (!stored || stored.address !== pageAddress(tab?.url ?? '')) return NO_USAGE;
  return { requests: stored.requests, reads: stored.reads, reused: stored.reused };
}

/**
 * Only what is switched on goes in the menu. With one item for a context, Chrome shows it at
 * the top level; several collapse into a submenu under the extension's name.
 */
async function buildMenus(settings: Settings): Promise<void> {
  await browser.contextMenus.removeAll();
  const menu = settings.contextMenu;
  // With image translation on, an image shows only that item; the page items stay on the rest of the page.
  const image = imageTranslationOn(settings);
  const contexts: ['page', ...('link' | 'image')[]] = image ? ['page', 'link'] : [...PAGE_CONTEXTS];
  if (menu.page) browser.contextMenus.create({ id: MENU_TOGGLE, title: t('翻译此页面'), contexts });
  if (menu.display) browser.contextMenus.create({ id: MENU_DISPLAY, title: t('切换双语对照 / 仅显示译文'), contexts });
  if (menu.selection) browser.contextMenus.create({ id: MENU_SELECTION, title: t('翻译这一段'), contexts: ['selection'] });
  if (image) browser.contextMenus.create({ id: MENU_IMAGE, title: t('翻译图片'), contexts: ['image'] });
}

let menusBuilt: Promise<void> = Promise.resolve();

/** One rebuild after another, each from what is stored when its turn comes: two at once would both add their items. */
function rebuildMenus(): Promise<void> {
  menusBuilt = menusBuilt.then(async () => buildMenus(await loadSettings())).catch(() => undefined);
  return menusBuilt;
}

/** An item that is switched off in the settings does not exist; updating it then fails quietly. */
async function updateMenu(id: string, title: Text): Promise<void> {
  await languageRead;
  await browser.contextMenus.update(id, { title: t(title) }).catch(() => undefined);
}

async function setSelectionMenu(translated: boolean): Promise<void> {
  await updateMenu(MENU_SELECTION, translated ? '还原这一段' : '翻译这一段');
}

async function frontTabId(): Promise<number | undefined> {
  return (await browser.tabs.query({ active: true, lastFocusedWindow: true }))[0]?.id;
}

let menuSync = 0;

/**
 * Brings the menu in line with the tab in front: whether its page is translated, and whether
 * the selection there already shows a translation. Called whenever another tab comes to the
 * front, when the page in front starts or ends a translation, and after the menus were built
 * anew. Each call asks afresh and a newer one overrules it, so an old answer is never written
 * over a newer one.
 */
async function syncMenus(tabId?: number): Promise<void> {
  const front = await frontTabId();
  const id = tabId ?? front;
  // A tab that is not in front has nothing to say, and must not overrule the sync of the one that is.
  if (id === undefined || id !== front) return;
  const run = ++menuSync;
  const state = await getTabState(id);
  if (run !== menuSync || id !== (await frontTabId()) || run !== menuSync) return;
  await updateMenu(MENU_TOGGLE, state.active ? '显示原文' : '翻译此页面');
  if (run !== menuSync) return;
  // What the item says by default, until the frame holding the focus there answers.
  await setSelectionMenu(false);
  if (run !== menuSync) return;
  void sendToTab(id, { type: 'reportSelection' }).catch(() => undefined);
}

const knownActive = new Map<number, boolean>();

async function onPageState(tabId: number, state: PageState): Promise<void> {
  // Do not let a slow badge or menu update delay or reorder frame stops.
  const changed = knownActive.get(tabId) !== state.active;
  if (changed) {
    knownActive.set(tabId, state.active);
    void sendToTab(tabId, { type: 'setState', active: state.active, framesOnly: true }).catch(() => undefined);
  }
  await setBadge(tabId, state);
  if (changed && (await frontTabId()) === tabId) void syncMenus(tabId);
}

/**
 * Translations showing in the frames of a tab. Only the top frame speaks for the tab, and a
 * paragraph translated by itself inside a frame, a mail body for one, is unknown to it.
 */
async function frameTranslations(tabId: number) {
  const counts = { translated: 0, separate: 0, total: 0, done: 0, failed: 0, mismatch: false, otherFailure: false };
  try {
    const results = await browser.scripting.executeScript({
      target: { tabId, allFrames: true },
      func: async () => window.__pureTranslateContext?.frameProgress?.() ?? null,
    });
    for (const { frameId, result } of results) {
      if (!frameId || !result) continue;
      counts.translated += result.translated;
      counts.separate += result.separate;
      counts.total += result.total;
      counts.done += result.done;
      counts.failed += result.failed;
      counts.mismatch ||= result.mismatch;
      counts.otherFailure ||= result.failed > 0 && !result.mismatch;
    }
  } catch {
    // A restricted page or a tab that just closed.
  }
  return counts;
}

async function sendToTab(tabId: number, message: ContentRequest, frameId?: number): Promise<unknown> {
  return browser.tabs.sendMessage(tabId, message, frameId === undefined ? undefined : { frameId });
}

/**
 * What the popup shows, after anything it did as well as when it opens: paragraphs translated
 * by themselves inside a frame count too, and so does what the page has cost.
 */
async function popupState(tabId: number): Promise<TabState> {
  let state = await getTabState(tabId, true);
  if (state.available) {
    const frames = await frameTranslations(tabId);
    state = { ...state, translated: state.translated + frames.translated,
      total: state.total + frames.total, done: state.done + frames.done,
      failed: state.failed + frames.failed, frameFailures: frames.failed,
      lastError: state.failed ? state.lastError : frames.otherFailure ? t('嵌入页面翻译失败，请重试。') :
        state.lastError || (frames.mismatch ? t('部分译文的数字或符号与原文不符，已保留原文。') : ''),
      separate: state.separate + frames.separate };
  }
  return { ...state, usage: await usageOf(tabId) };
}

async function getTabState(tabId: number, withLanguage = false): Promise<TabState> {
  try {
    const state = (await sendToTab(tabId, { type: 'getState', withLanguage }, 0)) as PageState;
    return { ...IDLE_PAGE_STATE, ...state, available: true };
  } catch {
    // No content script answered: either a restricted page or a tab opened before install.
    return { ...IDLE_PAGE_STATE, available: await isInjectable(tabId) };
  }
}

// Extension stores refuse content scripts even with host permissions.
const STORE_URL_RE = /^https:\/\/(chromewebstore\.google\.com|chrome\.google\.com\/webstore|microsoftedge\.microsoft\.com\/addons)/;

async function isInjectable(tabId: number): Promise<boolean> {
  const tab = await browser.tabs.get(tabId).catch(() => undefined);
  // Without host access (chrome://, other extensions) the url is not even exposed.
  return !!tab?.url && /^(https?|file):/.test(tab.url) && !STORE_URL_RE.test(tab.url);
}

async function ensureContentScript(tabId: number): Promise<boolean> {
  try {
    await sendToTab(tabId, { type: 'getState' }, 0);
    return true;
  } catch {
    if (!(await isInjectable(tabId))) return false;
    try {
      await browser.scripting.executeScript({
        target: { tabId, allFrames: true },
        files: ['/content-scripts/content.js'],
      });
      return true;
    } catch {
      return false;
    }
  }
}

/** Browsers run content scripts only on new page loads; without this an open tab stays dead after an update. */
async function injectIntoOpenTabs(): Promise<void> {
  const tabs = await browser.tabs.query({});
  await Promise.all(
    tabs.map(async ({ id }) => {
      if (id === undefined || !(await isInjectable(id))) return;
      await browser.scripting
        .executeScript({ target: { tabId: id, allFrames: true }, files: ['/content-scripts/content.js'] })
        .catch(() => undefined);
    }),
  );
}

/** Delivers a message, first bringing up the content script in tabs that lack it. */
async function sendToReadyTab(tabId: number, message: ContentRequest, frameId?: number): Promise<void> {
  if (!(await ensureContentScript(tabId))) return;
  // A just-injected script needs a moment before it listens.
  for (let attempt = 0; attempt < INJECTION_SETTLE_ATTEMPTS; attempt++) {
    try {
      await sendToTab(tabId, message, frameId);
      return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, INJECTION_SETTLE_MS));
    }
  }
}

async function toggleTab(tabId: number): Promise<void> {
  const state = await getTabState(tabId);
  if (state.available) await sendToReadyTab(tabId, { type: 'setState', active: !state.active });
}

/**
 * Bilingual or translation only. How a translation looks is one thing and whether there is one
 * is another: this never starts or ends a translation, so it only acts where one is showing.
 */
async function switchDisplay(tabId: number): Promise<void> {
  const state = await getTabState(tabId);
  if (!state.active && state.translated === 0 && (await frameTranslations(tabId)).translated === 0) return;
  const settings = await loadSettings();
  const url = (await browser.tabs.get(tabId)).url ?? '';
  const displayMode = resolveSettings(settings, url).displayMode === 'bilingual' ? 'translationOnly' : 'bilingual';
  await saveSettings(scopedPatch(settings, url, { displayMode }));
}

async function setBadge(tabId: number, state: PageState): Promise<void> {
  await browser.action.setBadgeText({ tabId, text: state.active ? (state.failed > 0 ? '!' : '译') : '' }).catch(() => undefined);
  await browser.action.setBadgeBackgroundColor({ tabId, color: state.failed > 0 ? '#dc2626' : '#2563eb' }).catch(() => undefined);
}
